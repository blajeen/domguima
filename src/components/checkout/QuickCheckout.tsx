"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { site } from "@/config/site";
import { ATENDIMENTO_ROUTE, atendimentoFields, internationalDisplay, quickCartMessage } from "@/lib/services/whatsapp";
import { useAttendants } from "@/lib/store/attendants";
import { useParcelamento } from "@/lib/store/parcelamento";
import { lineKey, useCart } from "@/lib/store/cart";
import { CartTotals } from "@/components/cart/CartTotals";
import { TabelaDeParcelas } from "@/components/product/TabelaDeParcelas";
import { Breadcrumbs } from "@/components/ui/Breadcrumbs";
import { Button } from "@/components/ui/Button";
import { campoStyles } from "@/components/ui/campo";
import { Icon } from "@/components/ui/Icon";
import { PriceTag } from "@/components/ui/PriceTag";

type DeliveryChoice = "local" | "retirada" | "outra";
type PaymentChoice = "" | "pix" | "dinheiro" | "cartao";

const RECEBIMENTO: Record<DeliveryChoice, string> = {
  local: "Entrega em Uberlândia",
  retirada: "Retirada no Santa Mônica",
  outra: "Outra cidade (frete a combinar)",
};

export function QuickCheckout() {
  const router = useRouter();
  const { items, ready, subtotal, savings, clear } = useCart();
  // Os mesmos atendentes do dialogo de WhatsApp, cadastrados no painel.
  const { contacts: sellers, mode } = useAttendants();
  // Em rodizio ou "menos ocupado" quem escolhe e a loja: esconder o radio evita
  // prometer ao cliente uma escolha que o servidor vai ignorar.
  const automatico = mode !== "customer_choice";
  const [name, setName] = useState("");
  const [delivery, setDelivery] = useState<DeliveryChoice>("local");
  const [sellerId, setSellerId] = useState(sellers[0]?.id ?? "");
  const [neighborhood, setNeighborhood] = useState("");
  const [payment, setPayment] = useState<PaymentChoice>("");
  const { anunciarAte } = useParcelamento();
  const PAGAMENTO: Record<Exclude<PaymentChoice, "">, string> = {
    pix: "Pix",
    dinheiro: "Dinheiro",
    cartao: `Cartão (até ${anunciarAte}x, com taxa)`,
  };
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (ready && items.length === 0 && !submitted) router.replace("/carrinho");
  }, [items.length, ready, router, submitted]);

  // Esvaziar o carrinho e sair da página só DEPOIS que o navegador montou o
  // POST: o envio é do próprio formulário, então um re-render durante o submit
  // apagaria os campos ocultos e o cliente chegaria ao WhatsApp sem o pedido.
  // O efeito roda numa tarefa seguinte, com o formulário já serializado.
  useEffect(() => {
    if (!submitted) return;
    clear();
    router.push("/pedido-enviado");
  }, [submitted, clear, router]);

  const escolhido = sellers.find((contact) => contact.id === sellerId);
  const message = quickCartMessage(
    items.map((item) => ({
      name: item.variant ? `${item.name} (${item.variant})` : item.name,
      quantity: item.quantity,
      price: item.price,
    })),
    subtotal,
    {
      name: name.trim(),
      delivery: RECEBIMENTO[delivery],
      neighborhood: delivery === "local" ? neighborhood.trim() : "",
      payment: payment ? PAGAMENTO[payment] : "",
      notes: notes.trim(),
    },
  );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    if (name.trim().length < 2) {
      event.preventDefault();
      setError("Informe seu nome para o vendedor identificar o pedido.");
      return;
    }
    // SEM preventDefault: quem envia é o navegador, para a rota, em aba nova
    // (target="_blank"). A rota registra o atendimento e redireciona para o
    // wa.me — é o único ponto em que o pedido rápido deixa rastro no painel.
    setSubmitted(true);
  }

  if (!ready || items.length === 0) {
    return <div className="site-shell py-16"><div className="skeleton mx-auto h-72 max-w-5xl rounded-card" /></div>;
  }

  return (
    <div className="site-shell py-6">
      <Breadcrumbs
        items={[
          { label: "Início", href: "/" },
          { label: "Carrinho", href: "/carrinho" },
          { label: "Finalizar no WhatsApp" },
        ]}
        siteUrl={site.url}
      />

      {/* Título sem rótulo acima, como no /checkout; o parágrafo já diz que o
          vendedor combina o resto. */}
      <div className="mt-4 max-w-2xl">
        <h1 className="text-balance text-titulo-lg font-bold text-grafite-900 sm:text-4xl">
          Finalizar no WhatsApp
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-600">
          Informe seu nome e como quer receber. O WhatsApp abre com o seu pedido já escrito: é só enviar para a Dom Guima confirmar.
        </p>
      </div>

      {/* POST nativo em aba nova: o nome, o bairro e a observação do cliente
          vão no CORPO da requisição, e não na query string de um GET — que
          ficaria guardada nos logs de acesso e no histórico do navegador. */}
      <form
        onSubmit={submit}
        action={ATENDIMENTO_ROUTE}
        method="post"
        target="_blank"
        rel="noopener"
        className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-8"
      >
        {atendimentoFields({
          attendantId: automatico || !escolhido ? "auto" : escolhido.id,
          kind: "quick_checkout",
          message,
          pagePath: "/checkout/rapido",
          customerName: name.trim(),
        }).map(([campo, valor]) => (
          <input key={campo} type="hidden" name={campo} value={valor} readOnly />
        ))}
        <div className="rounded-card border border-fio bg-white p-5 sm:p-6">
          <h2 className="text-lg font-bold text-grafite-900">Só o essencial</h2>
          <p className="mt-1 text-sm text-ink-500">Sem cadastro, sem CPF e sem dados de cartão.</p>

          <label className="mt-5 block text-sm font-semibold text-ink-700">
            Seu nome <span className="text-promo">*</span>
            <input
              value={name}
              onChange={(event) => { setName(event.target.value); setError(""); }}
              autoComplete="name"
              autoFocus
              placeholder="Como o vendedor pode chamar você?"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "nome-erro" : undefined}
              className={`mt-2 ${campoStyles}`}
            />
          </label>

          <fieldset className="mt-5">
            <legend className="text-sm font-semibold text-ink-700">Como prefere receber?</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <Choice
                name="delivery"
                checked={delivery === "local"}
                onChange={() => setDelivery("local")}
                title="Entrega em Uberlândia"
                text="Pronta entrega. Informe o bairro."
              />
              <Choice
                name="delivery"
                checked={delivery === "retirada"}
                onChange={() => setDelivery("retirada")}
                title="Retirada no Santa Mônica"
                text="Combinamos o horário."
              />
              <Choice
                name="delivery"
                checked={delivery === "outra"}
                onChange={() => setDelivery("outra")}
                title="Outra cidade"
                text="Frete e prazo pelo WhatsApp."
              />
            </div>
          </fieldset>

          {!automatico && (
            <fieldset className="mt-5">
              <legend className="text-sm font-semibold text-ink-700">Enviar o pedido para quem?</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {sellers.map((contact) => (
                  <Choice
                    key={contact.id}
                    name="seller"
                    checked={sellerId === contact.id}
                    onChange={() => setSellerId(contact.id)}
                    title={contact.name}
                    text={internationalDisplay(contact.number)}
                  />
                ))}
              </div>
            </fieldset>
          )}

          {delivery === "local" && (
            <label className="mt-5 block text-sm font-semibold text-ink-700">
              Bairro <span className="font-normal text-ink-500">(opcional)</span>
              <input
                value={neighborhood}
                onChange={(event) => setNeighborhood(event.target.value)}
                placeholder="Ex.: Santa Mônica"
                autoComplete="address-level3"
                className={`mt-2 ${campoStyles}`}
              />
            </label>
          )}

          <fieldset className="mt-5">
            <legend className="text-sm font-semibold text-ink-700">
              Forma de pagamento <span className="font-normal text-ink-500">(opcional)</span>
            </legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {(Object.keys(PAGAMENTO) as Array<Exclude<PaymentChoice, "">>).map((opcao) => (
                <Choice
                  key={opcao}
                  name="payment"
                  checked={payment === opcao}
                  onChange={() => setPayment(opcao)}
                  title={opcao === "cartao" ? "Cartão" : PAGAMENTO[opcao]}
                  text={opcao === "cartao" ? `Até ${anunciarAte}x, com taxa.` : "À vista, sem taxa."}
                />
              ))}
            </div>
          </fieldset>

          <label className="mt-5 block text-sm font-semibold text-ink-700">
            Observação <span className="font-normal text-ink-500">(opcional)</span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={3}
              placeholder="Horário, dúvida ou outra informação para o vendedor"
              className={`mt-2 resize-y ${campoStyles}`}
            />
          </label>

          {error && <p id="nome-erro" role="alert" className="mt-3 text-sm font-semibold text-promo">{error}</p>}

          <Button type="submit" variant="whatsapp" size="lg" fullWidth className="mt-5">
            <Icon name="whatsapp" />
            Finalizar no WhatsApp
          </Button>
          <p className="mt-3 text-center text-xs leading-relaxed text-ink-500">
            O WhatsApp abre com os produtos e valores já preenchidos. Nenhuma cobrança é feita pelo site.
          </p>
        </div>

        <aside className="h-fit rounded-card border border-fio bg-white p-5 lg:sticky lg:top-[calc(var(--header-h)+1.5rem)]">
          <h2 className="text-base font-bold text-grafite-900">Seu carrinho</h2>
          <ul className="mt-2 divide-y divide-fio">
            {items.map((item) => (
              <li key={lineKey(item)} className="flex gap-3 py-3">
                <span className="relative size-13 shrink-0 overflow-hidden rounded-card border border-fio bg-white">
                  {item.image && (
                    <Image src={item.image} alt="" fill sizes="52px" className="object-contain p-0.5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2-safe text-xs font-medium text-ink-700">
                    <span className="font-semibold tabular-nums text-grafite-900">{item.quantity}x</span> {item.name}
                  </p>
                  {item.variant && <p className="text-xs text-ink-500">{item.variant}</p>}
                  <PriceTag
                    size="compacto"
                    className="mt-1"
                    cents={item.price * item.quantity}
                    oldCents={item.oldPrice ? item.oldPrice * item.quantity : undefined}
                  />
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t border-fio pt-3">
            <CartTotals
              subtotal={subtotal}
              savings={savings}
              shipping="Combinado no WhatsApp"
              showSubtotal={false}
            />
            {/* Aqui não há escolha de pagamento: as parcelas ficam à mão,
                recolhidas, para o cliente já chegar ao vendedor sabendo. */}
            <TabelaDeParcelas cents={subtotal} rotulo="Parcelas no cartão (sem o frete)" className="mt-3" />
          </div>
        </aside>
      </form>
    </div>
  );
}

/** Mesma opção marcável das formas de pagamento do /checkout: rádio à vista (e com foco visível), grafite quando escolhida. */
function Choice({ name, checked, onChange, title, text }: { name: string; checked: boolean; onChange: () => void; title: string; text: string }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-control border p-3 text-sm transition-colors duration-(--duracao-toque) ${checked ? "border-grafite-900 bg-papel text-grafite-900" : "border-ink-200 hover:border-grafite-700"}`}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5 accent-grafite-900" />
      <span>
        <span className="block font-bold">{title}</span>
        <span className="mt-0.5 block text-xs text-ink-500">{text}</span>
      </span>
    </label>
  );
}
