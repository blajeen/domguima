import Image from "next/image";
import { buttonStyles } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { instagramStats, social } from "@/config/site";
import { getInstagramPosts } from "@/lib/services/instagram";
import { formatDate } from "@/lib/utils/format";

/**
 * Seção do Instagram. Se a Graph API estiver configurada, mostra os posts
 * reais; senão, mostra o convite para seguir, sem inventar publicação.
 */
export async function InstagramSection() {
  const posts = await getInstagramPosts(6);

  return (
    <section aria-labelledby="instagram-titulo">
      {/* Com o convite, o link do título repetiria o botão "Seguir" logo abaixo. */}
      <SectionHeader
        id="instagram-titulo"
        title="No Instagram"
        href={posts.length > 0 ? social.instagram : undefined}
        linkLabel="Abrir perfil"
      />

      {posts.length > 0 ? (
        <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-6">
          {posts.map((post) => (
            <a
              key={post.id}
              href={post.permalink}
              target="_blank"
              rel="noopener noreferrer"
              className="group relative aspect-square overflow-hidden rounded-card bg-papel-escuro"
            >
              <Image
                src={post.imageUrl}
                alt={post.caption?.slice(0, 120) ?? "Publicação da Dom Guima no Instagram"}
                fill
                sizes="(max-width: 640px) 33vw, 16vw"
                className="object-cover"
              />
              <span className="absolute inset-0 bg-grafite-950/0 transition-colors duration-(--duracao-toque) group-hover:bg-grafite-950/25" />
            </a>
          ))}
        </div>
      ) : (
        // Grafite chapado, sem gradiente nem sombra: é um bloco da página, não
        // algo que flutua.
        <div className="flex flex-col items-center gap-5 rounded-card bg-grafite-950 p-6 text-center sm:flex-row sm:p-7 sm:text-left">
          <Image
            src="/brand/logo-dom-guima-256.webp"
            alt=""
            width={96}
            height={96}
            className="size-18 shrink-0 object-contain sm:size-21"
          />

          <div className="min-w-0 flex-1">
            <p className="text-titulo font-bold text-papel">{social.instagramHandle}</p>
            {/* A mesma descrição do canal na página de contato. */}
            <p className="mt-1 text-sm leading-relaxed text-ink-300">
              É onde a loja mostra as novidades e os lançamentos.
            </p>
            {/* Dado real: contagem lida do perfil público, com a data. */}
            <p className="mt-3 text-sm text-ink-300">
              <strong className="font-bold text-ouro-claro">
                {instagramStats.followers.toLocaleString("pt-BR")}
              </strong>{" "}
              seguidores (consulta em {formatDate(instagramStats.verifiedAt)})
            </p>
          </div>

          <a
            href={social.instagram}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonStyles({ variant: "claro", size: "lg", className: "shrink-0" })}
          >
            <Icon name="instagram" />
            Seguir no Instagram
          </a>
        </div>
      )}
    </section>
  );
}
