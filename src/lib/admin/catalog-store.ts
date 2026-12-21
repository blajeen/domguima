import "server-only";

import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { revalidateTag, unstable_cache } from "next/cache";
import { normalizeOrderOrigin } from "@/lib/services/origem";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hasSupabaseConfig } from "./config";
import { defaultStoreSettings, initialCategories, initialProducts } from "./defaults";
import { normalizarVendaLojistas } from "./lojistas";
import { normalizarPostagens } from "@/lib/content/postagens";
import { canonicalizeOrderSellers, defaultSellers, normalizeSellers } from "./sellers";
import type { AdminCategoryRow, AdminOperationsState, AdminProductImage, AdminProductRow, AdminProductVariant, SalesOrderRecord, SellerRecord, StoreSettings } from "./types";

export interface InventoryMovementRecord {
  id: string;
  product_id: string;
  quantity_delta: number;
  stock_before: number;
  stock_after: number;
  reason: string;
  note: string | null;
  commission_percent: number;
  commission_cents: number;
  actor_id: string;
  created_at: string;
  /** Preenchido quando a baixa foi de uma variacao especifica, nao do produto. */
  variant_id?: string | null;
  /** Idempotency key for a daily sales batch, when applicable. */
  batch_id?: string;
  products?: { name: string; sku: string };
}

export interface AuditRecord {
  id: string;
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before_data: unknown;
  after_data: unknown;
  created_at: string;
}

export interface CatalogState {
  version: 1 | 2;
  catalogEnabled: boolean;
  products: AdminProductRow[];
  categories: AdminCategoryRow[];
  settings: StoreSettings;
  operations: AdminOperationsState;
  inventoryMovements: InventoryMovementRecord[];
  auditLogs: AuditRecord[];
  updatedAt: string;
}

const LOCAL_FILE = join(process.cwd(), "data", "admin-catalog.json");
const PRODUCT_BUCKET = "ecommerce-products";
let remoteStatePromise: Promise<CatalogState> | null = null;
let remoteStateExpiresAt = 0;

/**
 * Falso enquanto a migracao de variacoes nao foi aplicada ao banco.
 *
 * Serve para o painel avisar em vez de deixar o lojista montar uma grade de
 * cores que nao teria onde ser gravada. E atualizado a cada leitura.
 */
let variantesSuportadas = true;

export function areVariantsSupported(): boolean {
  return variantesSuportadas;
}

/** Tabela/coluna que ainda nao existe no banco, e nao uma falha de rede. */
function ehTabelaAusente(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "PGRST205" || error.code === "42P01" || /could not find the table/i.test(error.message ?? "");
}

export function createInitialState(): CatalogState {
  return {
    version: 2,
    catalogEnabled: false,
    products: initialProducts(),
    categories: initialCategories(),
    settings: { ...defaultStoreSettings },
    operations: defaultOperationsState(),
    inventoryMovements: [],
    auditLogs: [],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * @param fresh ignora o cache de 5s e relê a origem. Obrigatório antes de
 * qualquer escrita: gravar em cima de um retrato velho apaga o que outra
 * requisição acabou de salvar.
 */
export async function readCatalogState(fresh = false): Promise<CatalogState> {
  if (hasSupabaseConfig()) {
    if (fresh || !remoteStatePromise || Date.now() >= remoteStateExpiresAt) {
      remoteStateExpiresAt = Date.now() + 5_000;
      remoteStatePromise = readSupabaseCatalogState();
    }
    return remoteStatePromise;
  }

  try {
    return normalizeCatalogState(JSON.parse(await readFile(LOCAL_FILE, "utf8")) as Partial<CatalogState>);
  } catch {
    return createInitialState();
  }
}

// ===========================================================================
// LEITURA DA VITRINE (paginas publicas)
// ===========================================================================
//
// Incidente 20/12/2026: o projeto Supabase estourou a cota de trafego (egress)
// do plano gratis. Toda pagina publica usava `readCatalogState()` — oito
// consultas, entre elas ate 5.000 pedidos, 1.000 linhas de auditoria e 200
// movimentos de estoque, que a vitrine nunca mostra — e o cache era de 5 s por
// instancia. Quando o banco parou de responder, a vitrine caiu para o catalogo
// reserva do codigo (14/11): 30 produtos sumiram e os precos ficaram velhos.
//
// Agora a vitrine le so o que mostra (produtos ATIVOS, fotos, variacoes,
// categorias e configuracoes), guarda o resultado no cache de dados do Next
// por ate 5 min e o painel invalida esse cache ao salvar (tag "catalog", ver
// refreshCatalog em src/app/painel/actions.ts). Se o banco falhar, vale a
// ultima leitura boa — nunca o catalogo de 14/11.

/** Mesma tag que o painel ja expira em `refreshCatalog` (updateTag("catalog")). */
export const CATALOG_CACHE_TAG = "catalog";
/** Validade do retrato publico no cache de dados (compartilhado entre instancias). */
const PUBLIC_CACHE_SECONDS = 300;
/**
 * Memoria curta da instancia, so para nao consultar o cache de dados varias
 * vezes na mesma pagina (layout, header, rodape e pagina leem juntos). Curta
 * de proposito: uma instancia que nao viu o salvamento do painel so pode
 * atrasar a vitrine por estes segundos.
 */
const PUBLIC_MEMO_MS = 15_000;

let publicMemo: { promise: Promise<CatalogState>; expiresAt: number } | null = null;
/** Ultimo retrato publico lido com sucesso nesta instancia. */
let lastGoodPublicState: CatalogState | null = null;

const readPublicFromDataCache = unstable_cache(readSupabasePublicCatalogState, ["catalogo-publico-v1"], {
  revalidate: PUBLIC_CACHE_SECONDS,
  tags: [CATALOG_CACHE_TAG],
});

/**
 * Retrato da loja para as paginas publicas: so o que a vitrine mostra.
 *
 * Nao use para escrever nem no painel: aqui nao ha pedidos, auditoria nem
 * movimentos de estoque, e os produtos em rascunho/arquivados ficam de fora.
 *
 * Se o banco falhar, devolve a ultima leitura boa desta instancia. Sem
 * nenhuma, lanca o erro: a pagina com ISR continua servindo a versao anterior
 * em vez de ser refeita com o catalogo reserva de precos velhos.
 */
export async function readPublicCatalogState(): Promise<CatalogState> {
  // Sem Supabase o estado inteiro e um arquivo local: nao ha trafego a poupar.
  if (!hasSupabaseConfig()) return readCatalogState();

  let memo = publicMemo;
  if (!memo || Date.now() >= memo.expiresAt) {
    const leitura = readPublicFromDataCache().then((state) => {
      lastGoodPublicState = state;
      return state;
    });
    memo = { promise: leitura, expiresAt: Date.now() + PUBLIC_MEMO_MS };
    publicMemo = memo;
    // Falha nao fica guardada: a proxima chamada tenta de novo.
    leitura.catch(() => {
      if (publicMemo?.promise === leitura) publicMemo = null;
    });
  }

  try {
    return await memo.promise;
  } catch (error) {
    if (lastGoodPublicState) {
      console.warn("Catalogo indisponivel no Supabase; a vitrine usa a ultima leitura boa.", error);
      return lastGoodPublicState;
    }
    throw error;
  }
}

async function readSupabasePublicCatalogState(): Promise<CatalogState> {
  const supabase = createSupabaseAdminClient();
  const [settingsResult, categoriesResult, productsResult, imagesResult, variantsResult] = await Promise.all([
    supabase.from("store_settings").select("catalog_enabled,settings,updated_at").eq("id", "store").maybeSingle(),
    supabase.from("categories").select("*").order("sort_order", { ascending: true }),
    // `*` e nao uma lista de colunas: `variant_axis` so existe depois da
    // migracao de variacoes, e pedir coluna inexistente derrubaria a leitura.
    supabase.from("products").select("*").eq("status", "active").order("updated_at", { ascending: false }),
    supabase.from("product_images").select("product_id,src,alt,sort_order,is_primary").order("sort_order", { ascending: true }),
    supabase.from("product_variants").select("*").order("sort_order", { ascending: true }),
  ]);
  const variantesOk = !ehTabelaAusente(variantsResult.error);
  const firstError = [settingsResult, categoriesResult, productsResult, imagesResult].find((result) => result.error)?.error
    ?? (variantesOk ? variantsResult.error : null);
  if (firstError) throw new Error(`Nao foi possivel ler o catalogo publico no Supabase: ${firstError.message}`);

  if (!settingsResult.data && !categoriesResult.data?.length && !productsResult.data?.length) return createInitialState();

  const categories = (categoriesResult.data ?? []) as AdminCategoryRow[];
  const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
  const productRows = (productsResult.data ?? []) as AdminProductRow[];
  const ativos = new Set(productRows.map((product) => product.id));

  // Fotos e variacoes de produto inativo nao entram no retrato guardado.
  const imagesByProduct = new Map<string, AdminProductRow["product_images"]>();
  for (const image of (imagesResult.data ?? []) as AdminProductImage[]) {
    if (!ativos.has(image.product_id)) continue;
    const images = imagesByProduct.get(image.product_id) ?? [];
    images.push(image);
    imagesByProduct.set(image.product_id, images);
  }
  const variantsByProduct = new Map<string, AdminProductVariant[]>();
  for (const variant of (variantsResult.error ? [] : variantsResult.data ?? []) as AdminProductVariant[]) {
    if (!ativos.has(variant.product_id)) continue;
    const lista = variantsByProduct.get(variant.product_id) ?? [];
    lista.push(variant);
    variantsByProduct.set(variant.product_id, lista);
  }
  const products = productRows.map((product) => ({
    ...product,
    product_images: imagesByProduct.get(product.id) ?? [],
    product_variants: variantsByProduct.get(product.id) ?? [],
    categories: { name: categoryNames.get(product.category_id) ?? product.category_id },
  }));

  const settingsRow = settingsResult.data as { catalog_enabled?: boolean; settings?: Partial<StoreSettings> & { __operations?: AdminOperationsState }; updated_at?: string } | null;
  const { __operations, ...publicSettings } = settingsRow?.settings ?? {};
  const completo = normalizeOperations(__operations);
  // A vitrine so usa os atendentes e o product_meta (oferta programada, preco
  // "de" das opcoes). O resto (CRM, metas, postagens, lojistas) e do painel e
  // nao vai para o cache publico.
  const operations: AdminOperationsState = { ...defaultOperationsState(), sellers: completo.sellers, product_meta: completo.product_meta };

  return {
    version: 2,
    catalogEnabled: Boolean(settingsRow?.catalog_enabled),
    products,
    categories,
    settings: { ...defaultStoreSettings, ...publicSettings },
    operations,
    inventoryMovements: [],
    auditLogs: [],
    updatedAt: settingsRow?.updated_at ?? new Date().toISOString(),
  };
}

/** O que o ranking de "mais vendidos" precisa de cada pedido. */
export type RankingOrder = Pick<SalesOrderRecord, "status" | "created_at" | "items">;

const readRecentCompletedOrdersCached = unstable_cache(readSupabaseRecentCompletedOrders, ["pedidos-ranking-v1"], {
  revalidate: 900,
  tags: [CATALOG_CACHE_TAG],
});
let lastGoodRanking: RankingOrder[] = [];

/**
 * Pedidos concluidos dos ultimos ~31 dias, so com data, status e itens — o
 * suficiente para `recentUnits` montar o ranking de "mais vendidos". Antes a
 * vitrine baixava ate 5.000 pedidos completos (cliente, endereco, notas...).
 * Em falha devolve a ultima lista boa (ou vazia: a pagina cai para o selo
 * "mais vendido" do produto, que nao mexe em preco).
 */
export async function readRecentCompletedOrders(): Promise<RankingOrder[]> {
  if (!hasSupabaseConfig()) return (await readCatalogState()).operations.orders;
  try {
    lastGoodRanking = await readRecentCompletedOrdersCached();
  } catch (error) {
    console.warn("Pedidos para o ranking indisponiveis; usando a ultima lista boa.", error);
  }
  return lastGoodRanking;
}

async function readSupabaseRecentCompletedOrders(): Promise<RankingOrder[]> {
  // 32 dias: `recentUnits` olha 30 dias no fuso de Sao Paulo; a folga cobre o fuso.
  const desde = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await createSupabaseAdminClient()
    .from("sales_orders")
    .select("status,created_at,items")
    .eq("status", "completed")
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(5_000);
  if (error) throw new Error(`Nao foi possivel ler os pedidos do ranking: ${error.message}`);
  return (data ?? []) as RankingOrder[];
}

/**
 * Retrato minimo para a rota publica do WhatsApp: quem atende e as
 * configuracoes da loja, nada mais.
 *
 * `readCatalogState()` dispara oito consultas (entre elas ate 5.000 pedidos e
 * 1.000 linhas de historico) porque o painel precisa do catalogo inteiro. O
 * clique do cliente no botao de WhatsApp precisa de DOIS dados, e esperar o
 * catalogo inteiro antes do redirect e latencia no caminho mais critico do
 * site — alem de virar uma superficie publica de carga sobre o banco.
 */
export interface AttendantsSnapshot {
  sellers: SellerRecord[];
  settings: StoreSettings;
}

let attendantsPromise: Promise<AttendantsSnapshot> | null = null;
let attendantsExpiresAt = 0;

export async function readAttendantsState(): Promise<AttendantsSnapshot> {
  // Sem Supabase o estado inteiro e um arquivo local so: ler um recorte
  // separado nao economizaria nada e duplicaria a normalizacao.
  if (!hasSupabaseConfig()) {
    const state = await readCatalogState();
    return { sellers: state.operations.sellers, settings: state.settings };
  }

  if (!attendantsPromise || Date.now() >= attendantsExpiresAt) {
    attendantsExpiresAt = Date.now() + 5_000;
    const leitura = readSupabaseAttendants();
    attendantsPromise = leitura;
    // Falha NAO fica guardada no cache: uma consulta que caiu nao pode
    // contaminar todos os cliques dos 5 segundos seguintes.
    leitura.catch(() => {
      if (attendantsPromise === leitura) {
        attendantsPromise = null;
        attendantsExpiresAt = 0;
      }
    });
  }
  return attendantsPromise;
}

async function readSupabaseAttendants(): Promise<AttendantsSnapshot> {
  const { data, error } = await createSupabaseAdminClient().from("store_settings").select("settings").eq("id", "store").maybeSingle();
  if (error) throw new Error(`Nao foi possivel ler os atendentes no Supabase: ${error.message}`);
  const persisted = (data as { settings?: Partial<StoreSettings> & { __operations?: AdminOperationsState } } | null)?.settings ?? {};
  const { __operations, ...publicSettings } = persisted;
  // Mesma normalizacao de `normalizeOperations`: registro antigo do JSONB ganha
  // os campos novos e a lista vazia volta com os atendentes padrao.
  return { sellers: normalizeSellers(__operations?.sellers), settings: { ...defaultStoreSettings, ...publicSettings } };
}

export async function writeCatalogState(state: CatalogState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  if (hasSupabaseConfig()) {
    // `settings` guarda apenas a configuracao pequena e mutavel (vendedores e
    // product_meta). Pedidos NAO vao mais aqui: eles moram em sales_orders,
    // gravados por INSERT. Mandar a lista junto faria o replace competir com
    // o livro-razao e reintroduzir a perda de pedido concorrente.
    // Toda chave nova de operations entra nesta lista: o que ficar de fora nao
    // e gravado e some no proximo save (a venda para lojistas entrou aqui).
    const operationsSemPedidos = { sellers: state.operations.sellers, product_meta: state.operations.product_meta, contact_opt_outs: state.operations.contact_opt_outs, lojistas: state.operations.lojistas, crm_workflow: state.operations.crm_workflow, business: state.operations.business, postagens: state.operations.postagens };
    const persistedState = {
      ...state,
      settings: { ...state.settings, __operations: operationsSemPedidos },
    };
    const { error } = await createSupabaseAdminClient().rpc("replace_catalog_state", { p_state: persistedState });
    if (error) throw new Error(`Nao foi possivel salvar o catalogo no Supabase: ${error.message}`);
    remoteStateExpiresAt = Date.now() + 5_000;
    remoteStatePromise = Promise.resolve(structuredClone(state));
    // A vitrine desta instancia rele no proximo acesso; nas outras, o cache de
    // dados e expirado pelo `updateTag("catalog")` de quem salvou.
    publicMemo = null;
    return;
  }

  if (process.env.VERCEL) throw new Error("Configure o Supabase para salvar alteracoes em producao.");
  await mkdir(dirname(LOCAL_FILE), { recursive: true });
  await writeFile(LOCAL_FILE, JSON.stringify(state, null, 2), "utf8");
}

/**
 * Fila de mutações do processo.
 *
 * `mutateCatalogState` faz ler → alterar → gravar o estado inteiro. Sem
 * serialização, duas chamadas simultâneas leem o mesmo retrato e a última a
 * gravar apaga a alteração da primeira — pedidos somem e a numeração repete.
 * Encadear as mutações garante que cada uma leia o resultado da anterior.
 *
 * Limite conhecido: isso protege dentro de UMA instância. Em serverless com
 * várias instâncias simultâneas a corrida ainda existe, e a solução definitiva
 * é atomicidade no banco (sequência para o número do pedido e inserção
 * append-only em vez de substituir o estado inteiro).
 */
let mutationQueue: Promise<unknown> = Promise.resolve();

export function mutateCatalogState(change: (state: CatalogState) => void | Promise<void>, options: { privateOnly?: boolean } = {}): Promise<CatalogState> {
  const run = async (): Promise<CatalogState> => {
    if (options.privateOnly && hasSupabaseConfig()) {
      // Notes, goals and campaign expenses must never rewrite products or stock.
      // Compare-and-swap protects the private JSON against concurrent saves.
      const db = createSupabaseAdminClient();
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: row, error: readError } = await db.from("store_settings").select("settings,updated_at").eq("id", "store").maybeSingle();
        if (readError || !row) throw new Error("Não foi possível ler as configurações da loja.");
        const state = structuredClone(await readCatalogState(true));
        const original = structuredClone(state.operations);
        const originalLogs = new Set(state.auditLogs.map(log => log.id));
        await change(state);
        const persisted = row.settings as Record<string, unknown>;
        const privateData = { ...(persisted.__operations as Record<string, unknown> ?? {}) };
        for (const key of ["sellers", "product_meta", "contact_opt_outs", "lojistas", "crm_workflow", "business"] as const) {
          if (JSON.stringify(state.operations[key]) !== JSON.stringify(original[key])) privateData[key] = state.operations[key];
        }
        const updatedAt = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString();
        const { data: saved, error } = await db.from("store_settings").update({ settings: { ...persisted, __operations: privateData }, updated_at: updatedAt }).eq("id", "store").eq("updated_at", row.updated_at).select("id");
        if (error) throw new Error("Não foi possível salvar as configurações da loja.");
        if (!saved?.length) continue;
        const logs = state.auditLogs.filter(log => !originalLogs.has(log.id));
        if (logs.length) {
          const { error: auditError } = await db.from("audit_logs").insert(logs);
          if (auditError) console.warn("Anotação salva, mas o histórico não pôde ser registrado.", auditError.code);
        }
        invalidarCacheRemoto();
        return state;
      }
      throw new Error("As configurações mudaram em outra sessão. Tente novamente.");
    }
    // Leitura fresca: nunca partir do cache para escrever.
    const state = structuredClone(await readCatalogState(true));
    await change(state);
    if (!options.privateOnly) {
      state.catalogEnabled = true;
      state.settings.catalogEnabled = true;
    }
    await writeCatalogState(state);
    return state;
  };

  // A fila segue viva mesmo se uma mutação falhar.
  const result = mutationQueue.then(run, run);
  mutationQueue = result.catch(() => undefined);
  return result;
}

/**
 * Duplica o arquivo de uma imagem para um produto novo.
 *
 * Copia de verdade em vez de reaproveitar o mesmo caminho: se os dois produtos
 * apontassem para o mesmo arquivo, apagar a foto de um deixaria o outro sem
 * imagem — `deleteCatalogImage` remove o arquivo do Storage, nao so a
 * referencia.
 *
 * Imagem sem `storagePath` veio de URL externa; nesse caso nao ha arquivo
 * nosso para copiar e a propria URL e reaproveitada.
 */
export async function copyCatalogImage(storagePath: string | null, src: string, productId: string): Promise<{ src: string; storagePath: string | null }> {
  if (!storagePath) return { src, storagePath: null };
  const safeProduct = productId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const extension = storagePath.split(".").at(-1)?.toLowerCase() || "jpg";

  if (hasSupabaseConfig() && !storagePath.startsWith("/")) {
    const destino = `products/${safeProduct}/${Date.now()}-${randomUUID()}.${extension}`;
    const storage = createSupabaseAdminClient().storage.from(PRODUCT_BUCKET);
    const { error } = await storage.copy(storagePath, destino);
    // Falhar a copia nao pode derrubar a duplicacao inteira: sem a imagem o
    // produto novo ainda serve, e o operador sobe a foto na tela seguinte.
    if (error) return { src, storagePath: null };
    return { src: storage.getPublicUrl(destino).data.publicUrl, storagePath: destino };
  }

  if (process.env.VERCEL) return { src, storagePath: null };
  const relative = join("uploads", safeProduct, `${Date.now()}-${randomUUID()}.${extension}`).replace(/\\/g, "/");
  const origem = resolve(process.cwd(), "public", storagePath.replace(/^\//, ""));
  const destino = join(process.cwd(), "public", relative);
  try {
    await mkdir(dirname(destino), { recursive: true });
    await copyFile(origem, destino);
  } catch {
    return { src, storagePath: null };
  }
  return { src: `/${relative}`, storagePath: relative };
}

/**
 * Apaga pedidos em definitivo.
 *
 * Os movimentos de estoque NAO saem junto: inventory_movements nao tem vinculo
 * com sales_orders, entao a entrada e a baixa continuam no historico com o
 * numero do pedido na nota. Apagar o pedido some com ele dos relatorios, nao
 * com o rastro do que aconteceu no estoque.
 */
export async function deleteOrderRecords(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  if (hasSupabaseConfig()) {
    const { error } = await createSupabaseAdminClient().from("sales_orders").delete().in("id", ids);
    if (error) throw new Error(`Nao foi possivel excluir o(s) pedido(s): ${error.message}`);
    invalidarCacheRemoto();
    return ids.length;
  }
  const alvo = new Set(ids);
  let removidos = 0;
  await mutateCatalogState((state) => {
    const antes = state.operations.orders.length;
    state.operations.orders = state.operations.orders.filter((order) => !alvo.has(order.id));
    removidos = antes - state.operations.orders.length;
  });
  return removidos;
}

/**
 * Anota no pedido o atendimento que nasceu com ele (`lead_id`).
 *
 * O atendimento do checkout e criado DEPOIS do pedido (em `after()`, fora do
 * tempo de resposta do cliente), entao o vinculo so pode ser gravado depois. E
 * um UPDATE direcionado de uma coluna, como a exclusao acima faz com o DELETE —
 * nada de reescrever o pedido — e so vale enquanto o pedido ainda nao tem
 * vinculo: repetir nunca troca o atendimento de um pedido.
 *
 * Devolve `false` sem lancar quando a coluna ainda nao existe (migration
 * 202609210003 nao aplicada) ou o banco falha: quem chama e best-effort.
 */
export async function linkOrderToLead(orderId: string, leadId: string): Promise<boolean> {
  if (!orderId || !leadId) return false;
  if (hasSupabaseConfig()) {
    const { error } = await createSupabaseAdminClient().from("sales_orders").update({ lead_id: leadId }).eq("id", orderId).is("lead_id", null);
    if (error) {
      console.warn("Nao foi possivel vincular o pedido ao atendimento (aplique supabase/migrations/202609210003_origem_do_pedido.sql se a coluna lead_id ainda nao existe):", error.message);
      return false;
    }
    invalidarCacheRemoto();
    return true;
  }
  let vinculado = false;
  await mutateCatalogState((state) => {
    const order = state.operations.orders.find((item) => item.id === orderId);
    if (!order || order.lead_id) return;
    order.lead_id = leadId;
    vinculado = true;
  });
  return vinculado;
}

/**
 * Quantos movimentos de estoque o produto ja tem.
 *
 * Usado antes de excluir: inventory_movements.product_id tem ON DELETE
 * CASCADE, entao apagar o produto levaria junto todo o historico de venda e
 * entrada dele. Com historico, o caminho certo e arquivar.
 */
export async function countProductMovements(productId: string): Promise<number> {
  if (hasSupabaseConfig()) {
    const { count, error } = await createSupabaseAdminClient()
      .from("inventory_movements")
      .select("*", { count: "exact", head: true })
      .eq("product_id", productId);
    // Na duvida, trata como "tem historico": e melhor barrar uma exclusao
    // legitima do que apagar historico por causa de uma falha de leitura.
    if (error) return 1;
    return count ?? 0;
  }
  const state = await readCatalogState(true);
  return state.inventoryMovements.filter((item) => item.product_id === productId).length;
}

export async function deleteCatalogImage(storagePath: string): Promise<void> {
  if (hasSupabaseConfig() && !storagePath.startsWith("/")) {
    const { error } = await createSupabaseAdminClient().storage.from(PRODUCT_BUCKET).remove([storagePath]);
    if (error) throw new Error(`Nao foi possivel remover a imagem: ${error.message}`);
    return;
  }
  const publicRoot = resolve(process.cwd(), "public");
  const absolute = resolve(publicRoot, storagePath);
  // `sep` em vez de "\\" fixo: com a barra do Windows cravada, em Linux
  // (produção/CI) a condição barrava até caminho legítimo dentro de public/.
  if (!absolute.startsWith(`${publicRoot}${sep}`) && absolute !== publicRoot) throw new Error("Caminho de imagem invalido.");
  await unlink(absolute).catch(() => undefined);
}

async function readSupabaseCatalogState(): Promise<CatalogState> {
  const supabase = createSupabaseAdminClient();
  const [settingsResult, categoriesResult, productsResult, imagesResult, variantsResult, movementsResult, auditResult, ordersResult] = await Promise.all([
    supabase.from("store_settings").select("*").eq("id", "store").maybeSingle(),
    supabase.from("categories").select("*").order("sort_order", { ascending: true }),
    supabase.from("products").select("*").order("updated_at", { ascending: false }),
    supabase.from("product_images").select("*").order("sort_order", { ascending: true }),
    supabase.from("product_variants").select("*").order("sort_order", { ascending: true }),
    supabase.from("inventory_movements").select("*").order("created_at", { ascending: false }).limit(200),
    supabase.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(1_000),
    // Pedidos agora tem tabela propria. O limite aqui e so da leitura: como
    // nada mais reescreve a tabela inteira, o que passa dele continua guardado
    // no banco em vez de ser apagado. Folgado de proposito — os relatorios
    // financeiros somam esta lista, e um teto apertado daria numero errado.
    supabase.from("sales_orders").select("*").order("created_at", { ascending: false }).limit(5_000),
  ]);
  // A tabela de variacoes e tratada a parte: enquanto a migracao nao roda, a
  // ausencia dela nao pode derrubar a leitura do catalogo inteiro. Qualquer
  // OUTRO erro dela continua fatal de proposito — devolver lista vazia num
  // erro transitorio faria o proximo salvamento apagar as variacoes de todos
  // os produtos, porque o banco remove o que nao vem no payload.
  variantesSuportadas = !ehTabelaAusente(variantsResult.error);
  if (variantsResult.error && !variantesSuportadas) {
    console.warn("Variacoes indisponiveis: aplique a migracao 202609060001_variacoes.sql.");
  }
  const firstError = [settingsResult, categoriesResult, productsResult, imagesResult, movementsResult, auditResult, ordersResult].find((result) => result.error)?.error
    ?? (variantesSuportadas ? variantsResult.error : null);
  if (firstError) throw new Error(`Nao foi possivel ler o catalogo no Supabase: ${firstError.message}`);

  if (!settingsResult.data && !categoriesResult.data?.length && !productsResult.data?.length) return createInitialState();

  const categories = (categoriesResult.data ?? []) as AdminCategoryRow[];
  const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
  const imagesByProduct = new Map<string, AdminProductRow["product_images"]>();
  for (const image of (imagesResult.data ?? []) as AdminProductImage[]) {
    const images = imagesByProduct.get(image.product_id) ?? [];
    images.push(image);
    imagesByProduct.set(image.product_id, images);
  }
  const settingsRow = settingsResult.data as { catalog_enabled?: boolean; settings?: Partial<StoreSettings> & { __operations?: AdminOperationsState }; updated_at?: string } | null;
  const persistedSettings = settingsRow?.settings ?? {};
  const { __operations, ...publicSettings } = persistedSettings;
  const variantsByProduct = new Map<string, AdminProductVariant[]>();
  for (const variant of (variantsResult.data ?? []) as AdminProductVariant[]) {
    const lista = variantsByProduct.get(variant.product_id) ?? [];
    lista.push(variant);
    variantsByProduct.set(variant.product_id, lista);
  }
  const products = ((productsResult.data ?? []) as AdminProductRow[]).map((product) => ({
    ...product,
    product_images: imagesByProduct.get(product.id) ?? [],
    product_variants: variantsByProduct.get(product.id) ?? [],
    categories: { name: categoryNames.get(product.category_id) ?? product.category_id },
  }));

  // Vendedores e product_meta continuam no JSONB (config pequena e mutavel).
  // Os pedidos vem da tabela propria — nunca mais do JSONB.
  const operations = normalizeOperations(__operations);
  // normalizeOrderOrigin: antes da migration 202609210003 as colunas de origem
  // nao vem na linha, e o pedido tem de sair com os valores padrao.
  operations.orders = canonicalizeOrderSellers(((ordersResult.data ?? []) as SalesOrderRecord[]).map(normalizeOrderOrigin), operations.sellers);

  return {
    version: 2,
    catalogEnabled: Boolean(settingsRow?.catalog_enabled),
    products,
    categories,
    settings: { ...defaultStoreSettings, ...publicSettings },
    operations,
    inventoryMovements: enrichMovementCommissions((movementsResult.data ?? []) as InventoryMovementRecord[], (auditResult.data ?? []) as AuditRecord[]),
    auditLogs: (auditResult.data ?? []) as AuditRecord[],
    updatedAt: settingsRow?.updated_at ?? new Date().toISOString(),
  };
}

export function defaultOperationsState(): AdminOperationsState {
  return {
    sellers: defaultSellers(),
    orders: [],
    product_meta: {},
    crm_workflow: {},
    business: { monthlyTargets: {}, campaignBudgets: {}, orderCosts: {} },
    contact_opt_outs: [],
    lojistas: normalizarVendaLojistas(null),
    postagens: [],
  };
}

function normalizeOperations(value?: Partial<AdminOperationsState> | null): AdminOperationsState {
  // Cada atendente passa por normalizeSeller: registro antigo ({id, name,
  // active}) ganha os campos novos e o id legado "dom-guima" vira "juliano".
  // O JSONB so e corrigido de fato no proximo save do catalogo.
  const sellers = normalizeSellers(value?.sellers);
  return {
    sellers,
    // Os pedidos recebem o mesmo mapeamento: no modo local (sem Supabase) a
    // migration nunca roda, e a lista de atendentes nao pode discordar dos
    // pedidos no filtro e no relatorio.
    // E os pedidos gravados antes do controle de trafego ganham os campos de
    // origem com o valor padrao ("nao informado").
    orders: canonicalizeOrderSellers((Array.isArray(value?.orders) ? value.orders : []).map(normalizeOrderOrigin), sellers),
    product_meta: value?.product_meta && typeof value.product_meta === "object" ? value.product_meta : {},
    crm_workflow: value?.crm_workflow && typeof value.crm_workflow === "object" ? value.crm_workflow : {},
    business: value?.business && typeof value.business === "object" ? value.business : { monthlyTargets: {}, campaignBudgets: {}, orderCosts: {} },
    // Gravado antes desta lista existir = ninguem pediu para sair. So digitos,
    // sem repetir: e o formato das identidades de customers.ts.
    contact_opt_outs: normalizeContactOptOuts(value?.contact_opt_outs),
    // Gravado antes da venda para lojistas existir = desconto padrao (10%),
    // sem condicoes e sem preco especial.
    lojistas: normalizarVendaLojistas(value?.lojistas),
    postagens: normalizarPostagens(value?.postagens),
  };
}

function normalizeContactOptOuts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const digitos = value.flatMap((item) => (typeof item === "string" && /^\d{10,14}$/.test(item.trim()) ? [item.trim()] : []));
  return [...new Set(digitos)];
}

function normalizeCatalogState(value: Partial<CatalogState>): CatalogState {
  const fallback = createInitialState();
  return {
    ...fallback,
    ...value,
    version: 2,
    settings: { ...fallback.settings, ...(value.settings ?? {}) },
    operations: normalizeOperations(value.operations),
    products: Array.isArray(value.products) ? value.products : fallback.products,
    categories: Array.isArray(value.categories) ? value.categories : fallback.categories,
    inventoryMovements: Array.isArray(value.inventoryMovements) ? value.inventoryMovements : [],
    auditLogs: Array.isArray(value.auditLogs) ? value.auditLogs : [],
  };
}

// Compatibilidade com instalações anteriores à coluna de comissão: o RPC antigo
// ainda guarda esses dados no after_data do log de auditoria.
function enrichMovementCommissions(movements: InventoryMovementRecord[], audits: AuditRecord[]): InventoryMovementRecord[] {
  return movements.map((movement) => {
    if (Number(movement.commission_cents ?? 0) > 0) return movement;
    const match = audits.find((audit) => audit.action === "inventory.adjusted" && audit.entity_id === movement.product_id && Number((audit.after_data as { stock?: number } | null)?.stock) === Number(movement.stock_after) && Number((audit.after_data as { commissionCents?: number } | null)?.commissionCents ?? 0) > 0);
    if (!match) return movement;
    const data = match.after_data as { commissionPercent?: number; commissionCents?: number };
    return { ...movement, commission_percent: Number(data.commissionPercent ?? 0), commission_cents: Number(data.commissionCents ?? 0) };
  });
}

// ===========================================================================
// LIVRO-RAZAO
// ===========================================================================
//
// Pedidos, movimentos de estoque e auditoria so crescem. Ao contrario do
// catalogo, eles NUNCA passam por `replace_catalog_state` — cada operacao e um
// INSERT/UPDATE direcionado, numa unica transacao no banco.
//
// Era a substituicao do estado inteiro que fazia pedido simultaneo sumir (duas
// gravacoes liam o mesmo retrato e a ultima apagava a primeira) e que truncava
// o historico no teto de leitura do app a cada salvamento.
//
// Fora do Supabase (desenvolvimento em arquivo) o mesmo contrato e cumprido
// pela fila de mutacoes, que ja serializa tudo dentro do processo.

/** Marcador substituido pelo numero do pedido, que so existe dentro da transacao. */
const NUMERO_DO_PEDIDO = "{{number}}";

export interface LedgerMovementDraft {
  id?: string;
  product_id: string;
  /** Quando presente, a baixa sai do estoque desta opcao, nao do produto. */
  variant_id?: string | null;
  /** Negativo baixa estoque, positivo devolve. */
  quantity_delta: number;
  reason: string;
  /** Pode conter o marcador `{{number}}`, trocado pelo numero real do pedido. */
  note?: string | null;
  commission_percent?: number;
  commission_cents?: number;
  actor_id: string;
  batch_id?: string | null;
}

export interface LedgerAuditDraft {
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before_data: unknown;
  after_data: Record<string, unknown>;
}

export type OrderDraft = Omit<SalesOrderRecord, "number">;

/** Estoque insuficiente ou produto inexistente, detectado dentro da transacao. */
export class LedgerStockError extends Error {
  constructor(readonly kind: "insufficient" | "missing", readonly productId: string) {
    super(kind === "insufficient" ? `Estoque insuficiente para ${productId}.` : `Produto ${productId} nao encontrado.`);
    this.name = "LedgerStockError";
  }
}

export interface CreateOrderResult {
  order: SalesOrderRecord;
  /** true quando o mesmo request_id ja tinha pedido: nada foi gravado de novo. */
  alreadyExisted: boolean;
}

export interface UpdateOrderResult {
  order: SalesOrderRecord | null;
  found: boolean;
  /** false quando o status atual nao era o esperado (ex.: confirmar duas vezes). */
  applied: boolean;
}

/**
 * Cria o pedido, baixa o estoque, registra os movimentos e a auditoria — tudo
 * junto ou nada. O numero vem do banco: dois pedidos simultaneos nunca recebem
 * o mesmo.
 */
export async function createOrderRecord(
  draft: OrderDraft,
  movements: LedgerMovementDraft[] = [],
  audit?: LedgerAuditDraft,
): Promise<CreateOrderResult> {
  const ordenados = ordenarPorProduto(movements);

  if (hasSupabaseConfig()) {
    const { data, error } = await createSupabaseAdminClient().rpc("create_sales_order_v2", {
      p_order: draft,
      p_movements: ordenados,
      p_audit: audit ?? null,
    });
    if (error) throw traduzirErroDeEstoque(error.message, "Nao foi possivel registrar o pedido");
    invalidarCacheRemoto();
    const payload = data as { already_existed: boolean; order: SalesOrderRecord };
    // Antes da migration 202609210003 a RPC antiga devolve a linha sem as colunas de origem.
    return { order: normalizeOrderOrigin(payload.order), alreadyExisted: Boolean(payload.already_existed) };
  }

  return mutarLivroRazaoLocal((state) => {
    const existente = draft.request_id ? state.operations.orders.find((order) => order.request_id === draft.request_id) : undefined;
    if (existente) return { order: existente, alreadyExisted: true };

    const number = proximoNumeroLocal(state, draft.created_at);
    const order: SalesOrderRecord = { ...draft, number };
    aplicarMovimentosLocais(state, ordenados, number);
    state.operations.orders.unshift(order);
    if (audit) state.auditLogs.unshift(montarAuditoria(audit, { number }));
    return { order, alreadyExisted: false };
  });
}

/**
 * Confirma ou cancela um pedido junto com o movimento de estoque
 * correspondente. `expectedStatus` trava a transicao: confirmar duas vezes o
 * mesmo pedido nao baixa o estoque duas vezes.
 */
export async function updateOrderRecord(
  orderId: string,
  expectedStatus: SalesOrderRecord["status"] | null,
  patch: Partial<Pick<SalesOrderRecord, "status" | "seller_id" | "seller_name" | "cancelled_at" | "cancelled_by">>,
  movements: LedgerMovementDraft[] = [],
  audit?: LedgerAuditDraft,
): Promise<UpdateOrderResult> {
  const ordenados = ordenarPorProduto(movements);

  if (hasSupabaseConfig()) {
    const { data, error } = await createSupabaseAdminClient().rpc("update_sales_order_status_v2", {
      p_id: orderId,
      p_expected_status: expectedStatus,
      p_patch: patch,
      p_movements: ordenados,
      p_audit: audit ?? null,
    });
    if (error) throw traduzirErroDeEstoque(error.message, "Nao foi possivel atualizar o pedido");
    invalidarCacheRemoto();
    const payload = data as { found: boolean; applied: boolean; order?: SalesOrderRecord };
    return { order: payload.order ? normalizeOrderOrigin(payload.order) : null, found: Boolean(payload.found), applied: Boolean(payload.applied) };
  }

  return mutarLivroRazaoLocal((state) => {
    const order = state.operations.orders.find((item) => item.id === orderId);
    if (!order) return { order: null, found: false, applied: false };
    if (expectedStatus !== null && order.status !== expectedStatus) return { order, found: true, applied: false };

    aplicarMovimentosLocais(state, ordenados, order.number);
    Object.assign(order, patch);
    if (audit) state.auditLogs.unshift(montarAuditoria(audit, { number: order.number }));
    return { order, found: true, applied: true };
  });
}

/**
 * O estoque e travado linha a linha no banco; ordenar por produto evita que
 * dois pedidos com itens em comum travem em ordem invertida (deadlock).
 */
function ordenarPorProduto(movements: LedgerMovementDraft[]): LedgerMovementDraft[] {
  return [...movements].sort((a, b) =>
    a.product_id.localeCompare(b.product_id) || (a.variant_id ?? "").localeCompare(b.variant_id ?? ""));
}

/** Reconhece as excecoes que `apply_order_stock` levanta e devolve algo tratavel. */
function traduzirErroDeEstoque(message: string, prefixo: string): Error {
  const insuficiente = /ESTOQUE_INSUFICIENTE:(\S+)/.exec(message);
  if (insuficiente) return new LedgerStockError("insufficient", insuficiente[1]);
  const ausente = /PRODUTO_NAO_ENCONTRADO:(\S+)/.exec(message);
  if (ausente) return new LedgerStockError("missing", ausente[1]);
  return new Error(`${prefixo}: ${message}`);
}

function invalidarCacheRemoto() {
  remoteStatePromise = null;
  remoteStateExpiresAt = 0;
  publicMemo = null;
  // Pedido mexe no estoque que a vitrine mostra. "max" = a proxima visita ainda
  // ve o retrato anterior e o novo e lido em segundo plano (uma leitura so).
  // Fora de Server Action/Route Handler o Next recusa a chamada: nesse caso o
  // retrato publico vence sozinho em ate 5 min, como as paginas com ISR.
  try {
    revalidateTag(CATALOG_CACHE_TAG, "max");
  } catch {
    // sem contexto de revalidacao: segue com a validade normal do cache
  }
}

/** Caminho de desenvolvimento: mesma semantica, gravada no arquivo pela fila. */
async function mutarLivroRazaoLocal<T>(change: (state: CatalogState) => T): Promise<T> {
  let resultado!: T;
  await mutateCatalogState((state) => {
    resultado = change(state);
  });
  return resultado;
}

function aplicarMovimentosLocais(state: CatalogState, movements: LedgerMovementDraft[], number: string) {
  const agora = new Date().toISOString();
  for (const movement of movements) {
    const product = state.products.find((item) => item.id === movement.product_id);
    if (!product) throw new LedgerStockError("missing", movement.product_id);

    // Mesma regra do banco: com variacao, o saldo mexido e o da opcao, e o
    // estoque do produto vira a soma das opcoes ativas.
    const opcao = movement.variant_id ? (product.product_variants ?? []).find((item) => item.id === movement.variant_id) : undefined;
    if (movement.variant_id && !opcao) throw new LedgerStockError("missing", movement.product_id);

    const antes = opcao ? opcao.stock : product.stock;
    const depois = antes + movement.quantity_delta;
    if (depois < 0) throw new LedgerStockError("insufficient", movement.product_id);

    if (opcao) {
      opcao.stock = depois;
      product.stock = (product.product_variants ?? []).filter((item) => item.active).reduce((soma, item) => soma + item.stock, 0);
    } else {
      product.stock = depois;
    }
    product.updated_at = agora;
    if (movement.quantity_delta < 0) product.last_sale_at = agora;
    if (movement.quantity_delta > 0) product.last_stock_entry_at = agora;

    state.inventoryMovements.unshift({
      id: movement.id ?? randomUUID(),
      product_id: movement.product_id,
      variant_id: movement.variant_id ?? null,
      quantity_delta: movement.quantity_delta,
      stock_before: antes,
      stock_after: depois,
      reason: movement.reason,
      note: (movement.note ?? "").replaceAll(NUMERO_DO_PEDIDO, number) || null,
      commission_percent: movement.commission_percent ?? 0,
      commission_cents: movement.commission_cents ?? 0,
      actor_id: movement.actor_id,
      created_at: agora,
      ...(movement.batch_id ? { batch_id: movement.batch_id } : {}),
    });
  }
}

function montarAuditoria(audit: LedgerAuditDraft, extra: Record<string, unknown>): AuditRecord {
  return {
    id: randomUUID(),
    actor_id: audit.actor_id,
    action: audit.action,
    entity_type: audit.entity_type,
    entity_id: audit.entity_id,
    before_data: audit.before_data,
    after_data: { ...audit.after_data, ...extra },
    created_at: new Date().toISOString(),
  };
}

/**
 * Numeracao no modo arquivo. Usa o maior sequencial ja emitido no dia (e nao a
 * contagem de pedidos) para que cancelar ou apagar um pedido nunca reemita um
 * numero que ja existiu.
 */
function proximoNumeroLocal(state: CatalogState, createdAt: string): string {
  const dia = dataEmSaoPaulo(createdAt);
  const prefixo = `DG-${dia.replaceAll("-", "")}-`;
  const ultimo = state.operations.orders.reduce((maior, order) => {
    if (!order.number?.startsWith(prefixo)) return maior;
    const sequencial = Number(order.number.slice(prefixo.length));
    return Number.isFinite(sequencial) && sequencial > maior ? sequencial : maior;
  }, 0);
  return `${prefixo}${String(ultimo + 1).padStart(3, "0")}`;
}

function dataEmSaoPaulo(value: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

/**
 * URL para o NAVEGADOR enviar a foto direto ao Storage.
 *
 * O caminho antigo — arquivo dentro da Server Action — bate no teto de corpo
 * de requisicao da hospedagem (~4,5 MB), medido em producao como HTTP 413
 * FUNCTION_PAYLOAD_TOO_LARGE. Foto de celular passa disso sozinha, e o
 * `bodySizeLimit` do next.config nao vence um limite de plataforma.
 *
 * Com a URL assinada o arquivo nunca passa pelo servidor: o limite que vale e
 * o do bucket (4 MB por arquivo), aplicado pelo proprio Storage.
 */
export async function createImageUploadTarget(productId: string, extension: string): Promise<{ storagePath: string; signedUrl: string; src: string }> {
  if (!hasSupabaseConfig()) throw new Error("Configure o Supabase para enviar imagens.");
  const safeProduct = productId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const storagePath = `products/${safeProduct}/${Date.now()}-${randomUUID()}.${extension}`;
  const storage = createSupabaseAdminClient().storage.from(PRODUCT_BUCKET);
  const { data, error } = await storage.createSignedUploadUrl(storagePath);
  if (error || !data) throw new Error(`Nao foi possivel preparar o envio: ${error?.message ?? "sem resposta"}`);
  return { storagePath, signedUrl: data.signedUrl, src: storage.getPublicUrl(storagePath).data.publicUrl };
}

/**
 * Confirma que o arquivo chegou mesmo ao Storage.
 *
 * Sem isso, um envio que falhou no meio do caminho gravaria no catalogo uma
 * imagem que nao existe — a vitrine mostraria quadro quebrado.
 */
export async function imageExistsInStorage(storagePath: string): Promise<boolean> {
  if (!hasSupabaseConfig()) return false;
  const pasta = storagePath.split("/").slice(0, -1).join("/");
  const arquivo = storagePath.split("/").at(-1)!;
  const { data, error } = await createSupabaseAdminClient().storage.from(PRODUCT_BUCKET).list(pasta, { search: arquivo, limit: 1 });
  return !error && (data ?? []).some((item) => item.name === arquivo);
}
