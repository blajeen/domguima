import type { Product, ProductVariant } from "./types";

/**
 * CATÁLOGO RESERVA: VAZIO DE PROPÓSITO (pedido do dono, 21/12/2026)
 * =================================================================
 *
 * Até 21/12 este arquivo trazia um catálogo fixo (lista do lojista de
 * agosto + loja-produtos.ts de 14/11). Quando o Supabase estourou a cota
 * (20/12), o site caiu nesse catálogo: 30 produtos sumiram, apareceram
 * produtos que não estavam mais à venda e o Vendedor copiou tudo.
 *
 * Dono: "deletar esse catálogo antigo e, se der alguma coisa, só sumir tudo".
 * Por isso a reserva é uma lista vazia: sem banco, a vitrine fica sem produto
 * (e mostra o aviso de falar no WhatsApp), nunca um produto ou preço velho.
 * A única fonte de produto é o banco (painel da loja).
 */

export const VOLTAGEM: ProductVariant = { name: "Voltagem", options: ["110V", "220V"] };

export const products: Product[] = [];
