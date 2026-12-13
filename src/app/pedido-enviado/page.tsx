import type { Metadata } from "next";
import { buttonStyles, ButtonLink } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { whatsapp } from "@/config/site";
import { genericMessage, internationalDisplay } from "@/lib/services/whatsapp";
import { loadPublicStoreSettings } from "@/lib/catalog/database";
import { WhatsAppChooser } from "@/components/layout/WhatsAppChooser";

export const metadata: Metadata = {
  title: "Pedido enviado",
  description: "Recebemos o seu pedido na Dom Guima.",
  robots: { index: false, follow: false },
};

export default async function OrderSentPage({ searchParams }: { searchParams: Promise<{ tipo?: string; numero?: string; pedido?: string }> }) {
  const [params, settings] = await Promise.all([searchParams, loadPublicStoreSettings()]);
  const siteOrder = params.tipo === "site";
  // O pedido do checkout ja tem um atendimento (e, no rodizio, um atendente).
  // Com o id, o botao leva o cliente a quem cuida do pedido em vez de sortear
  // outra pessoa. Quem valida o valor e a rota do WhatsApp.
  const orderId = siteOrder && typeof params.pedido === "string" ? params.pedido.slice(0, 80) : undefined;
  return (
    <div className="mx-auto max-w-2xl px-4 py-20 text-center">
      {/* Ícone solto, como nas outras telas de estado: sem círculo em volta e
          sem o verde, que na loja é só de ação de WhatsApp. */}
      <Icon name="check" size={40} className="mx-auto text-ouro-texto" />
      <h1 className="mt-4 text-balance text-titulo-lg font-bold text-grafite-900 sm:text-4xl">
        {siteOrder ? "Solicitação recebida!" : "Pedido enviado!"}
      </h1>
      <p className="mx-auto mt-3 max-w-md text-base leading-relaxed text-ink-600">
        {siteOrder
          ? `Recebemos sua solicitação${params.numero ? ` ${params.numero}` : ""} pelo site. A equipe da Dom Guima vai conferir os dados e entrar em contato para confirmar o pedido.`
          : "Abrimos uma conversa no WhatsApp com o resumo do seu pedido. Se a janela não abriu, é só clicar no botão abaixo: o resumo continua lá."}
      </p>
      <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-ink-600">
        {siteOrder
          ? "A confirmação do pedido, do frete, do prazo e do pagamento será feita diretamente com você antes de qualquer cobrança."
          : "Vamos confirmar o frete, o prazo e a forma de pagamento com você antes de qualquer cobrança."}
      </p>

      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <WhatsAppChooser
          message={genericMessage}
          orderId={orderId}
          className={buttonStyles({ variant: "whatsapp", size: "lg" })}
        >
          <Icon name="whatsapp" />
          {siteOrder ? "Falar com a Dom Guima" : `Abrir WhatsApp ${internationalDisplay(settings.whatsappNumber || whatsapp.number)}`}
        </WhatsAppChooser>
        <ButtonLink href="/" variant="secundario" size="lg">
          Continuar comprando
        </ButtonLink>
      </div>
    </div>
  );
}
