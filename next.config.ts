import type { NextConfig } from "next";

const supabaseUrl = process.env.SUPABASE_URL?.trim();

const nextConfig: NextConfig = {
  experimental: {
    // Permite enviar um lote de imagens do painel (cada arquivo continua
    // limitado a 4 MB na ação e o lote a 40 MB).
    serverActions: { bodySizeLimit: "45mb" },
  },
  images: {
    // A cota de otimização de imagens da Vercel acabou (fotos novas davam 402 e não apareciam):
    // as fotos vão direto da origem. O painel já salva em WebP.
    // shortcut: sem redimensionar por tela; voltar a otimizar se o plano da Vercel passar a cobrir.
    unoptimized: true,
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      // Fotos do Instagram, quando a Graph API estiver configurada.
      { protocol: "https", hostname: "scontent.cdninstagram.com" },
      { protocol: "https", hostname: "**.cdninstagram.com" },
      { protocol: "https", hostname: "**.fbcdn.net" },
      // Fotos de autor das avaliações do Google.
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "places.googleapis.com" },
      // CDN da Shopee, caso o catálogo seja importado com URLs remotas.
      { protocol: "https", hostname: "down-br.img.susercontent.com" },
      { protocol: "https", hostname: "**.susercontent.com" },
      // Fotos enviadas pelo painel administrativo e armazenadas no Supabase Storage.
      { protocol: "https", hostname: "**.public.blob.vercel-storage.com" },
      { protocol: "https", hostname: "usiwdhadqfrqigbvvlsw.supabase.co" },
      ...(supabaseUrl ? [{ protocol: "https" as const, hostname: new URL(supabaseUrl).hostname }] : []),
    ],
  },
  poweredByHeader: false,
  // Link curto da bio do Instagram (dono, 13/12/2026: "reduz esse link pra não
  // ficar poluído"). Leva à home com a origem marcada, e o painel mostra que a
  // visita veio do Instagram. Temporário (307): o destino pode mudar.
  async redirects() {
    return [
      { source: "/ig", destination: "/?utm_source=instagram&utm_medium=bio", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
};

export default nextConfig;
