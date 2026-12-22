import type { MetadataRoute } from "next";
import { site } from "@/config/site";
import { getCatalogCategories, getSellableProducts } from "@/lib/catalog/queries";
import { institutionalPages } from "@/lib/content/institucional";

/**
 * Sem isto o mapa era gerado uma vez, na publicação, e envelhecia: em
 * 20/12/2026 tinha 31 produtos que saíram do site e faltavam 27 à venda.
 * Sem `lastModified`: a data de geração em todas as linhas não diz nada ao
 * Google, que passa a ignorar o campo.
 */
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [categories, products] = await Promise.all([getCatalogCategories(), getSellableProducts()]);

  return [
    { url: site.url, changeFrequency: "daily", priority: 1 },
    {
      url: `${site.url}/ofertas`,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${site.url}/mais-vendidos`,
      changeFrequency: "daily",
      priority: 0.8,
    },
    ...categories.map((category) => ({
      url: `${site.url}/categoria/${category.slug}`,
      changeFrequency: "daily" as const,
      priority: 0.8,
    })),
    ...products.map((product) => ({
      url: `${site.url}/produto/${product.slug}`,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...institutionalPages.map((page) => ({
      url: `${site.url}/institucional/${page.slug}`,
      changeFrequency: "monthly" as const,
      priority: 0.3,
    })),
  ];
}
