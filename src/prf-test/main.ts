// R2b: prueba de Face ID (WebAuthn PRF). docs/PLAN-R2.md §2.
// Página aparte: NO importa nada de la bóveda (src/app, src/storage, src/crypto, src/backup) ni Dexie,
// y no guarda nada (ni localStorage ni IndexedDB). La salida PRF solo vive en memoria: en pantalla
// se muestran 8 caracteres de su SHA-256, nunca el valor, y nada va a la consola ni a la red.
import './prf-test.css';
import {
  describeError,
  errorHint,
  parseUaVersions,
  shortHash,
  toBytes,
  verdict,
  verdictText,
} from './diagnostics';

const SALT_LABEL = 'billetera-virtual/prueba-prf/v1';
const PASSKEY_NAME = 'Billetera · prueba Face ID';
const TIMEOUT_MS = 60_000;

// ---------- DOM mínimo, sin innerHTML ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(list: HTMLDListElement, label: string, value: string): HTMLElement {
  const dt = el('dt', undefined, label);
  const dd = el('dd', undefined, value);
  list.append(dt, dd);
  return dd;
}

const root = document.getElementById('prf-root');
if (!root) throw new Error('No se encontró #prf-root');

root.append(el('h1', undefined, 'Prueba de Face ID'));
root.append(
  el(
    'p',
    'lead',
    'Esta página no toca tu bóveda. Crea una passkey de prueba y comprueba que Face ID devuelva siempre la misma clave (la extensión PRF).',
  ),
);

// ---------- Diagnóstico ----------

const diagSection = el('section', 'card');
diagSection.append(el('h2', undefined, 'Diagnóstico'));
const diag = el('dl', 'diag');
diagSection.append(diag);
root.append(diagSection);

const nav = navigator as Navigator & { standalone?: boolean };
const standalone = nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
row(diag, 'Abierta desde', standalone ? 'el ícono (app instalada)' : 'el navegador (no el ícono)');

const ua = parseUaVersions(navigator.userAgent);
row(diag, 'Dispositivo', ua.device);
row(diag, 'iOS según "OS x_y"', ua.os ?? '—');
row(diag, 'Safari según "Version/"', ua.safari ?? '—');
row(diag, 'Dominio (RP ID)', location.hostname);
const webauthnDd = row(diag, 'WebAuthn', '…');
const platformDd = row(diag, 'Face ID / Touch ID', '…');
const capsDd = row(diag, 'PRF según el navegador', '…');

const uaDetails = el('details', 'ua');
uaDetails.append(el('summary', undefined, 'userAgent completo'), el('code', undefined, navigator.userAgent));
diagSection.append(uaDetails);
diagSection.append(
  el(
    'p',
    'note',
    'En iOS recientes el userAgent puede decir "OS 18_6" aunque tengas otra versión. Anotá también la de Ajustes › General › Información.',
  ),
);

const hasWebAuthn = 'PublicKeyCredential' in window;
webauthnDd.textContent = hasWebAuthn ? 'sí' : 'no';

async function fillCapabilities(): Promise<void> {
  if (!hasWebAuthn) {
    platformDd.textContent = 'no (sin WebAuthn)';
    capsDd.textContent = 'no (sin WebAuthn)';
    return;
  }
  try {
    const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    platformDd.textContent = available ? 'sí' : 'no';
  } catch (e) {
    platformDd.textContent = `error: ${describeError(e)}`;
  }
  if (!('getClientCapabilities' in PublicKeyCredential)) {
    capsDd.textContent = 'no se puede consultar (sin getClientCapabilities)';
    return;
  }
  try {
    const caps = await PublicKeyCredential.getClientCapabilities();
    const prf = caps['extension:prf'];
    capsDd.textContent = prf === undefined ? 'no lo informa' : prf ? 'sí' : 'no';
  } catch (e) {
    capsDd.textContent = `error: ${describeError(e)}`;
  }
}

// ---------- Pasos ----------

const stepsSection = el('section', 'card');
stepsSection.append(el('h2', undefined, 'Pasos'));
stepsSection.append(
  el(
    'p',
    'note',
    'Cada botón pide Face ID una vez. Si ya creaste la passkey (acá, en Safari o desde el ícono), podés ir directo a las lecturas: iOS te deja elegirla.',
  ),
);
root.append(stepsSection);

function step(label: string): { button: HTMLButtonElement; status: HTMLParagraphElement } {
  const wrap = el('div', 'step');
  const button = el('button', undefined, label);
  button.type = 'button';
  const status = el('p', 'status', 'Sin hacer.');
  status.setAttribute('aria-live', 'polite');
  wrap.append(button, status);
  stepsSection.append(wrap);
  return { button, status };
}

const createStep = step('1. Crear passkey de prueba');
const read1Step = step('2. Primera lectura');
const read2Step = step('3. Segunda lectura');

const resultSection = el('section', 'card result');
resultSection.append(el('h2', undefined, 'Resultado'));
const resultText = el('p', 'verdict', verdictText('pending'));
resultText.setAttribute('aria-live', 'polite');
resultSection.append(resultText);
root.append(resultSection);

const back = el('a', 'back', 'Volver a la app');
back.href = './';
root.append(back);

// ---------- Estado en memoria ----------

let busy = false;
let credentialId: Uint8Array<ArrayBuffer> | null = null;
const readings: [Uint8Array | null, Uint8Array | null] = [null, null];
// La sal se calcula al cargar: entre el toque y el pedido de WebAuthn no puede haber ningún
// `await`, porque iOS podría dejar de considerarlo un gesto tuyo y responder NotAllowedError.
let saltBytes: Uint8Array<ArrayBuffer> | null = null;

function salt(): Uint8Array<ArrayBuffer> {
  if (saltBytes === null) throw new Error('La sal todavía no está lista.');
  return saltBytes;
}

function random(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

function setBusy(value: boolean): void {
  busy = value;
  for (const b of [createStep.button, read1Step.button, read2Step.button]) b.disabled = value;
}

function showError(target: HTMLParagraphElement, e: unknown): void {
  const hint = errorHint(e);
  target.textContent = `❌ ${describeError(e)}${hint === null ? '' : ` — ${hint}`}`;
  target.classList.add('bad');
}

function wipe(bytes: Uint8Array | null): void {
  bytes?.fill(0);
}

function updateVerdict(): void {
  const [first, second] = readings;
  const v = verdict(first, second);
  resultText.textContent = verdictText(v);
  resultText.classList.toggle('good', v === 'equal');
  resultText.classList.toggle('bad', v === 'different');
  if (v !== 'pending') {
    // Ya se comparó: la salida no se guarda más.
    wipe(first);
    wipe(second);
    readings[0] = null;
    readings[1] = null;
  }
}

async function guarded(target: HTMLParagraphElement, action: () => Promise<void>): Promise<void> {
  if (busy) return;
  setBusy(true);
  target.classList.remove('bad', 'good');
  target.textContent = 'Esperando Face ID…';
  try {
    await action();
  } catch (e) {
    showError(target, e);
  } finally {
    setBusy(false);
  }
}

async function createPasskey(): Promise<void> {
  if (!hasWebAuthn) throw new Error('Este navegador no tiene WebAuthn.');
  const cred = await navigator.credentials.create({
    publicKey: {
      rp: { id: location.hostname, name: 'Billetera (prueba)' },
      user: { id: random(16), name: PASSKEY_NAME, displayName: PASSKEY_NAME },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      attestation: 'none',
      timeout: TIMEOUT_MS,
      extensions: { prf: { eval: { first: salt() } } },
    },
  });
  if (!(cred instanceof PublicKeyCredential)) throw new Error('No se creó una passkey.');
  credentialId = new Uint8Array(cred.rawId.slice(0));
  const prf = cred.getClientExtensionResults().prf;
  const parts = [`✅ Passkey creada (id ${await shortHash(credentialId)}).`];
  if (prf === undefined) {
    parts.push('❌ El navegador no devolvió la extensión PRF.');
  } else {
    parts.push(prf.enabled === true ? 'PRF habilitado: sí.' : `PRF habilitado: ${String(prf.enabled ?? 'no informado')}.`);
    if (prf.results !== undefined) {
      const out = toBytes(prf.results.first);
      parts.push(`Ya devolvió una salida al crearla: ${await shortHash(out)}.`);
      wipe(out);
    }
  }
  createStep.status.textContent = parts.join(' ');
  createStep.status.classList.toggle('good', prf?.enabled === true);
}

async function read(index: 0 | 1, target: HTMLParagraphElement): Promise<void> {
  if (!hasWebAuthn) throw new Error('Este navegador no tiene WebAuthn.');
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      allowCredentials: credentialId === null ? [] : [{ type: 'public-key', id: credentialId }],
      userVerification: 'required',
      timeout: TIMEOUT_MS,
      extensions: { prf: { eval: { first: salt() } } },
    },
  });
  if (!(assertion instanceof PublicKeyCredential)) throw new Error('No se obtuvo la passkey.');
  const usedId = await shortHash(new Uint8Array(assertion.rawId.slice(0)));
  const first = assertion.getClientExtensionResults().prf?.results?.first;
  if (first === undefined) {
    target.textContent = `❌ Face ID respondió (passkey ${usedId}), pero sin salida PRF: no hay PRF.`;
    target.classList.add('bad');
    resultText.textContent = '❌ No hay PRF en este contexto.';
    resultText.classList.add('bad');
    return;
  }
  const out = toBytes(first);
  wipe(readings[index]);
  readings[index] = out;
  target.textContent = `✅ Resumen ${await shortHash(out)} (passkey ${usedId}).`;
  target.classList.add('good');
  updateVerdict();
}

createStep.button.addEventListener('click', () => {
  void guarded(createStep.status, createPasskey);
});
read1Step.button.addEventListener('click', () => {
  void guarded(read1Step.status, () => read(0, read1Step.status));
});
read2Step.button.addEventListener('click', () => {
  void guarded(read2Step.status, () => read(1, read2Step.status));
});

async function prepareSalt(): Promise<void> {
  setBusy(true);
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SALT_LABEL));
    saltBytes = new Uint8Array(digest);
    setBusy(false);
  } catch (e) {
    // Sin la sal no hay prueba: los botones quedan deshabilitados.
    showError(createStep.status, e);
  }
}

void prepareSalt();
void fillCapabilities();
