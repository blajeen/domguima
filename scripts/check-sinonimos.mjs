// Rode com: node scripts/check-sinonimos.mjs
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const src = fileURLToPath(new URL("../src", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": src } });
const { contemBusca, sinonimos } = await jiti.import("@/lib/utils/sinonimos.ts");

const inox = "Refrigerador Electrolux IF41S Inox Look";
const duplex = "Geladeira Electrolux Frost Free 320L Duplex TF38";
for (const busca of ["geladeira", "Geladeiras", "refrigerador", "refrigeradores", "gela", "refri", "geladera", "geladeira electrolux", "GELADEIRA E"]) {
  assert.equal(contemBusca(inox, busca), true, `${busca} -> inox`);
  assert.equal(contemBusca(duplex, busca), true, `${busca} -> duplex`);
}
assert.equal(contemBusca(duplex, "geladeira inox"), false);
assert.equal(contemBusca("Smart TV LG 75", "televisão"), true);
assert.equal(contemBusca("Micro-ondas Electrolux", "microondas"), true);
assert.equal(contemBusca("Fritadeira Air Fryer Britânia", "airfryer"), true);
assert.equal(contemBusca("Máquina de Lavar Electrolux", "lavadora"), true);
assert.equal(contemBusca("Cooktop Consul", "fogão"), true);
assert.equal(contemBusca("Ventilador Mondial", "geladeira"), false);
assert.equal(contemBusca("Ventilador Mondial", "ventiladores"), true);
assert.equal(contemBusca("Smart TV LG 75", "tvs"), true);
assert.deepEqual(sinonimos("ventilador"), []);

console.log("Sinônimos da busca OK");
