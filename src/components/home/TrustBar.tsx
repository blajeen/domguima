import { reputacaoDaLoja, type CanalReputacao } from "@/lib/catalog/reputacao";
import { formatNota } from "@/lib/utils/format";

/**
 * Faixa de confiança, logo abaixo do banner: primeiro o que faz o cliente
 * comprar da Dom Guima (pronta entrega, retirada, produto novo com nota),
 * depois as notas do Google e da Shopee. A data da consulta das notas fica na
 * seção de avaliações, mais abaixo; aqui ela fazia a faixa parecer velha.
 * Cidade e CNPJ continuam no rodapé.
 */
export async function TrustBar() {
  const { google, shopee } = await reputacaoDaLoja();

  return (
    <section aria-label="Por que comprar na Dom Guima" className="border-y border-fio bg-white">
      {/* No celular, duas colunas curtas; a partir do sm, uma linha com "·". */}
      <ul className="site-shell grid grid-cols-2 gap-x-3 gap-y-1.5 py-3 text-apoio text-ink-600 sm:flex sm:flex-wrap sm:items-baseline sm:gap-x-3 sm:[&>li+li]:before:mr-3 sm:[&>li+li]:before:text-ink-400 sm:[&>li+li]:before:content-['·']">
        <li><strong className="font-semibold text-grafite-900">Pronta entrega</strong> em Uberlândia</li>
        <li>Retirada no <strong className="font-semibold text-grafite-900">Santa Mônica</strong></li>
        <li className="col-span-2 sm:col-span-1"><strong className="font-semibold text-grafite-900">Novo e lacrado</strong>, com nota e garantia</li>
        <Nota canal={google} />
        <Nota canal={shopee} />
      </ul>
    </section>
  );
}

function Nota({ canal }: { canal: CanalReputacao }) {
  return (
    <li>
      <strong className="font-semibold text-grafite-900">{formatNota(canal.nota)}</strong> {canal.preposicao}{" "}
      {canal.canal} ({canal.avaliacoes.toLocaleString("pt-BR")})
    </li>
  );
}
