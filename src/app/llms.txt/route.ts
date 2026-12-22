import { company, site, social, whatsappContacts } from "@/config/site";
import { getCatalogCategories } from "@/lib/catalog/queries";

/** Resumo da loja para assistentes de IA (llmstxt.org). Só fatos que o site já publica. */
export const revalidate = 3600;

export async function GET() {
  const categories = await getCatalogCategories();
  const text = `# ${site.name}

> ${site.shortDescription}

- Loja em Uberlândia-MG: ${company.address}, ${company.district}, CEP ${company.postalCode}
- Entrega em Uberlândia e região, ou retirada no bairro ${company.district}
- Pagamento: Pix, dinheiro ou cartão
- A compra é fechada pelo WhatsApp: ${whatsappContacts.map((contact) => contact.display).join(" ou ")}
- Instagram: ${social.instagram}

## Categorias

${categories.map((category) => `- [${category.name}](${site.url}/categoria/${category.slug})`).join("\n")}

## Páginas

- [Ofertas](${site.url}/ofertas)
- [Mais vendidos](${site.url}/mais-vendidos)
- [Sobre a loja](${site.url}/institucional/sobre-nos)
- [Frete e entrega](${site.url}/institucional/frete-e-entrega)
- [Trocas e devoluções](${site.url}/institucional/trocas-e-devolucoes)
`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
