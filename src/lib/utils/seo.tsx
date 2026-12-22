import type { Metadata } from "next";
import { company, site, social, whatsapp } from "@/config/site";

export function absoluteUrl(path = "/"): string {
  return new URL(path, site.url).toString();
}

/** Limite prático do Google para título e descrição antes de cortar com "…". */
const TITULO_MAX = 60;
const DESCRICAO_MAX = 155;

const IMAGEM_DA_LOJA = {
  url: "/brand/social-dom-guima.jpg",
  width: 1200,
  height: 630,
  alt: `${site.legalName} — ${site.tagline}`,
};

/** Nome longo dispensa o " | Dom Guima": o Google cortaria o fim de qualquer jeito. */
export function tituloDaPagina(title: string): Metadata["title"] {
  const completo = `${title} | ${site.name}`;
  return { absolute: completo.length <= TITULO_MAX ? completo : title };
}

/** Descrição em uma linha, com a cidade no fim e sem cortar palavra. */
export function descricaoComCidade(text: string, final: string): string {
  // O lojista cola textos do WhatsApp: *negrito* e emoji não servem no Google.
  const limpo = text.replace(/[*_]|\p{Extended_Pictographic}|\uFE0F/gu, " ").replace(/\s+/g, " ").trim();
  const espaco = DESCRICAO_MAX - final.length - 1;
  let inicio = limpo;
  if (limpo.length > espaco) {
    const corte = limpo.slice(0, espaco - 1);
    const frase = Math.max(corte.lastIndexOf(". "), corte.lastIndexOf("! "));
    // Frase inteira quando ela aproveita bem o espaço; senão, palavra inteira.
    inicio = frase > espaco * 0.55
      ? corte.slice(0, frase + 1)
      : `${corte.slice(0, corte.lastIndexOf(" ")).replace(/[\s,;:.–—-]+$/, "")}…`;
  } else if (limpo && !/[.!?…]$/.test(limpo)) {
    inicio = `${limpo}.`;
  }
  return `${inicio} ${final}`.trim();
}

/**
 * Metadados de página de lista ou de texto. O Next substitui o `openGraph` do
 * layout inteiro (não mescla), então a imagem precisa ir junto: sem ela o link
 * no WhatsApp saía sem prévia.
 */
export function metadadosDaPagina({ title, description, path }: { title: string; description: string; path: string }): Metadata {
  return {
    title: tituloDaPagina(title),
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      locale: "pt_BR",
      siteName: site.legalName,
      title: `${title} | ${site.name}`,
      description,
      url: path,
      images: [IMAGEM_DA_LOJA],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} | ${site.name}`,
      description,
      images: [IMAGEM_DA_LOJA.url],
    },
  };
}

/** Endereço que não existe: fora do índice e sem herdar o canonical da home. */
export function metadadosNaoEncontrado(title: string): Metadata {
  return { title, robots: { index: false, follow: true }, alternates: { canonical: null } };
}

/**
 * JSON-LD da organização. Só declara o que é verificável: nome, logo, canais
 * oficiais e o telefone que a própria loja publica.
 */
export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": ["OnlineStore", "Store"],
    "@id": `${site.url}#organization`,
    name: site.legalName,
    alternateName: site.name,
    url: site.url,
    logo: absoluteUrl("/brand/logo-dom-guima.png"),
    description: site.longDescription,
    areaServed: { "@type": "City", name: "Uberlândia" },
    address: {
      "@type": "PostalAddress",
      streetAddress: `${company.address}, ${company.district}`,
      addressLocality: "Uberlândia",
      addressRegion: "MG",
      postalCode: company.postalCode,
      addressCountry: "BR",
    },
    telephone: `+${whatsapp.number}`,
    image: absoluteUrl(IMAGEM_DA_LOJA.url),
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer service",
      telephone: `+${whatsapp.number}`,
      availableLanguage: ["Portuguese"],
    },
    sameAs: [social.instagram, social.shopee, social.google].filter(
      (url): url is string => Boolean(url),
    ),
  };
}

/** Habilita a caixa de busca do site no Google. */
export function websiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${site.url}#website`,
    url: site.url,
    name: site.name,
    inLanguage: "pt-BR",
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${site.url}/busca?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}

export function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  );
}
