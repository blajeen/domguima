import { normalize } from "./format";

/**
 * Palavras que o cliente usa para o mesmo produto. O cadastro escreve
 * "Refrigerador", o cliente digita "geladeira": sem isto a busca não acha.
 * Tudo sem acento e em minúsculas. Para ensinar outra palavra, acrescente aqui.
 */
const GRUPOS: string[][] = [
  ["geladeira", "refrigerador", "geladera", "refrigirador", "refigerador"],
  ["tv", "televisao", "televisoes", "televisor"],
  ["micro-ondas", "microondas"],
  ["air fryer", "airfryer", "fritadeira"],
  ["maquina de lavar", "lavadora"],
  ["cooktop", "fogao", "fogoes"],
];

/** "ventiladores" → "ventilador": o cadastro está no singular. */
export const singular = (termo: string) => termo.length < 4 ? termo.replace(/^tvs$/, "tv") : termo.replace(/(?<=r)es$|(?<=[a-z])s$/, "");

/** Outras formas de dizer o termo (já normalizado). Vazio quando não há. */
export function sinonimos(termo: string): string[] {
  const base = singular(termo);
  const grupo = GRUPOS.find((palavras) =>
    // Quem ainda está digitando ("gela", "refri") já é entendido.
    palavras.some((palavra) => palavra === termo || palavra === base || (base.length >= 4 && palavra.startsWith(base))),
  );
  return grupo ?? [];
}

const comoPalavra = (palavra: string) => new RegExp(`(^|[^a-z0-9])${palavra}`);

/** O texto (já normalizado) fala do termo por algum sinônimo? */
export function temSinonimo(texto: string, termo: string): boolean {
  return sinonimos(termo).some((palavra) => comoPalavra(palavra).test(texto));
}

/** Filtro das listas do painel: o texto inteiro digitado ou todas as palavras, com sinônimos. */
export function contemBusca(texto: string, busca: string): boolean {
  const alvo = normalize(texto);
  const procurado = normalize(busca);
  if (!procurado || alvo.includes(procurado)) return true;
  return procurado.split(/\s+/).every((termo) => alvo.includes(singular(termo)) || temSinonimo(alvo, termo));
}
