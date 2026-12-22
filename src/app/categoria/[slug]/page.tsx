import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CarregandoLista } from "@/components/catalog/CarregandoLista";
import { CatalogView } from "@/components/catalog/CatalogView";
import { parseFilterState, parseSort, priceRangesFor, toProductFilters } from "@/lib/catalog/filters";
import { getAllProducts, getBrands, getCatalogCategories, getProductsByCategory, queryProducts } from "@/lib/catalog/queries";
import type { Category } from "@/lib/catalog/types";
import { descricaoComCidade, metadadosDaPagina, metadadosNaoEncontrado } from "@/lib/utils/seo";

type SearchParams = Record<string, string | string[] | undefined>;

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}

/** Pré-gera as rotas de categoria — todas conhecidas em tempo de build. */
/**
 * Rede de seguranca do cache.
 *
 * O salvamento do painel ja revalida esta rota na hora (refreshCatalog). Este
 * teto existe para o caso de a revalidacao falhar: sem ele a pagina ficava
 * congelada no build ate o proximo deploy, e um produto reabastecido continuava
 * anunciado como indisponivel por dias.
 */
export const revalidate = 300;

export async function generateStaticParams() {
  return (await getCatalogCategories()).map((category) => ({ slug: category.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const category = (await getCatalogCategories()).find((item) => item.slug === slug);
  if (!category) return metadadosNaoEncontrado("Categoria não encontrada");

  return metadadosDaPagina({
    title: `${category.name} em Uberlândia`,
    description: descricaoComCidade(category.description, "Pronta entrega em Uberlândia-MG."),
    path: `/categoria/${category.slug}`,
  });
}

export default async function CategoryPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const category = (await getCatalogCategories()).find((item) => item.slug === slug);
  if (!category) {
    // Com o banco fora do ar as categorias caem para a lista reserva. Esta
    // leitura lança o erro nesse caso: melhor um erro passageiro do que dizer
    // ao Google (404) que uma categoria de verdade deixou de existir.
    await getAllProducts();
    notFound();
  }

  // A checagem acima fica FORA do Suspense: depois que o esqueleto começa a ser
  // enviado, a resposta já saiu como 200 e não dá mais para responder 404.
  return (
    <Suspense fallback={<CarregandoLista />}>
      <ProdutosDaCategoria category={category} searchParams={searchParams} />
    </Suspense>
  );
}

async function ProdutosDaCategoria({ category, searchParams }: { category: Category; searchParams: PageProps["searchParams"] }) {
  const query = await searchParams;
  const filters = parseFilterState(query);
  const sort = parseSort(query.ordem);

  const products = await queryProducts(
    toProductFilters(filters, sort, { categoryId: category.id }),
  );
  // Marcas e faixas de preço do filtro saem da categoria inteira, não do
  // resultado já filtrado — senão a opção some assim que o usuário a marca.
  const categoryProducts = await getProductsByCategory(category.id);
  const brands = getBrands(categoryProducts);

  return (
    <CatalogView
      title={category.name}
      description={category.description}
      breadcrumbs={[
        { label: "Início", href: "/" },
        { label: category.name },
      ]}
      products={products}
      brands={brands}
      priceRanges={priceRangesFor(categoryProducts)}
      filters={filters}
      sort={sort}
    />
  );
}
