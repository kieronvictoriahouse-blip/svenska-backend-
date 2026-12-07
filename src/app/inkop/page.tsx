'use client';
import { useEffect, useRef, useState } from 'react';
import { ajouter, bilanTournee, lireFile, nouvelleCle, retirerConfirmees, type SaisieLocale, UNITE_PAR_TYPE } from '@/lib/supply/inkop/file';

/* ═══════════════════════════════════════════════════════════════
   INKÖPSASSISTENT (S08) — page téléphone pour la personne qui achète
   en Suède. Suédois d'abord. Accès par jeton « Inkop » (30 jours,
   révocable), reçu dans le fragment du lien (#t=…) puis gardé dans le
   téléphone. Aucune donnée client, aucun accès au back-office.

   · liste par priorité (påfyllning → tillväxt → test), cochée au fil
     des achats, prix au-dessus du maximum signalé ;
   · scan EAN par la caméra (BarcodeDetector) quand le téléphone le
     permet, sinon saisie ;
   · rupture, remplaçant (EAN + prix), colis pesés, km, temps, frais,
     photo du ticket ; bilan du jour et rémunération PRÉLIMINAIRE ;
   · hors connexion : file d'envoi idempotente, liste et page gardées
     (service worker /inkop-sw.js). Aucun achat n'est payé par l'app.
   ═══════════════════════════════════════════════════════════════ */

const CLE_JETON = 'sc_inkop_jeton';
const CLE_FILE = 'sc_inkop_file';
const CLE_DAG = 'sc_inkop_dag';
const CLE_KVITTON = 'sc_inkop_kvitton';

const PRIO: Record<string, [string, string]> = { reassort: ['Påfyllning', '#B42318'], croissance: ['Tillväxt', '#1D6B3A'], tests: ['Test', '#5A5248'] };
const STATUT: Record<string, string> = { klar: '✓ Klar', delvis: 'Delvis', slut: 'Slut', kvar: 'Kvar' };

const s = {
  sida: { fontFamily: 'system-ui, sans-serif', maxWidth: 560, margin: '0 auto', padding: 14, color: '#1C2028', background: '#F7F3EE', minHeight: '100vh' } as React.CSSProperties,
  kort: { background: '#fff', border: '1px solid #E7E1D8', borderRadius: 12, padding: 12, marginBottom: 12 } as React.CSSProperties,
  falt: { width: '100%', fontSize: 17, padding: 10, border: '1px solid #E1DBD2', borderRadius: 10, minHeight: 48, boxSizing: 'border-box' } as React.CSSProperties,
  knapp: { width: '100%', fontSize: 17, padding: 12, borderRadius: 10, border: 'none', background: '#1C2028', color: '#fff', minHeight: 48, marginTop: 8 } as React.CSSProperties,
  liten: { fontSize: 15, padding: '8px 10px', borderRadius: 8, border: '1px solid #D8D1C6', background: '#fff', color: '#1C2028', minHeight: 40 } as React.CSSProperties,
  rad: { display: 'flex', gap: 8, marginTop: 8 } as React.CSSProperties,
};

type Kvitto = { saisie: SaisieLocale; photo: string };
type Dag = { jour: string; saisies: SaisieLocale[] };

const idag = () => new Date().toLocaleDateString('sv-SE');
const lireJson = <T,>(cle: string, defaut: T): T => { try { return JSON.parse(localStorage.getItem(cle) || '') ?? defaut; } catch { return defaut; } };

/** Photo réduite sur le téléphone (1600 px, JPEG 0,7) : quelques centaines de ko au lieu de plusieurs Mo. */
async function reduire(fichier: File): Promise<string> {
  const url = URL.createObjectURL(fichier);
  try {
    const img = await new Promise<HTMLImageElement>((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } finally { URL.revokeObjectURL(url); }
}

export default function Inkop() {
  const [jeton, setJeton] = useState<string | null>(null);
  const [lista, setLista] = useState<any>(null);
  const [fil, setFil] = useState<SaisieLocale[]>([]);
  const [dag, setDag] = useState<Dag>({ jour: '', saisies: [] });
  const [kvitton, setKvitton] = useState<Kvitto[]>([]);
  const [info, setInfo] = useState('');
  const [typ, setTyp] = useState<SaisieLocale['type']>('prix');
  const [ean, setEan] = useState('');
  const [varde, setVarde] = useState('');
  const [produkt, setProdukt] = useState<string | null>(null);
  const [skannar, setSkannar] = useState(false);
  const [kvittoKr, setKvittoKr] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const strom = useRef<MediaStream | null>(null);

  useEffect(() => {
    // Jeton reçu dans le fragment : rangé dans le téléphone, puis effacé de l'adresse.
    const m = window.location.hash.match(/t=([^&]+)/);
    if (m) {
      localStorage.setItem(CLE_JETON, decodeURIComponent(m[1]));
      history.replaceState(null, '', window.location.pathname);
    }
    setJeton(localStorage.getItem(CLE_JETON));
    setFil(lireFile(localStorage.getItem(CLE_FILE)));
    const d = lireJson<Dag>(CLE_DAG, { jour: '', saisies: [] });
    setDag(d.jour === idag() ? d : { jour: idag(), saisies: [] });
    setKvitton(lireJson<Kvitto[]>(CLE_KVITTON, []));
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/inkop-sw.js', { scope: '/inkop' }).catch(() => undefined);
    const enLigne = () => { skicka(); skickaKvitton(); };
    window.addEventListener('online', enLigne);
    return () => { window.removeEventListener('online', enLigne); stoppaKamera(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (jeton) hamta(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [jeton]);

  const spara = (f: SaisieLocale[]) => { setFil(f); localStorage.setItem(CLE_FILE, JSON.stringify(f)); };
  const sparaDag = (d: Dag) => { setDag(d); localStorage.setItem(CLE_DAG, JSON.stringify(d)); };
  const sparaKvitton = (k: Kvitto[]) => {
    setKvitton(k);
    try { localStorage.setItem(CLE_KVITTON, JSON.stringify(k)); } catch { setInfo('Telefonens minne är fullt: skicka kvittona när du har nät.'); }
  };

  /* Jeton refusé (401 : révoqué, expiré ou inconnu) : le téléphone oublie le jeton et la liste
     (noms, quantités, prix), lisibles sinon hors connexion (contre-audit Conversion du 7/12, écart 3).
     Les saisies non envoyées restent : un nouveau lien les enverra. */
  function glomJeton() {
    localStorage.removeItem(CLE_JETON);
    localStorage.removeItem('sc_inkop_lista');
    setJeton(null);
    setLista(null);
    setInfo('Länken gäller inte längre. Be butiken om en ny länk. Osända registreringar finns kvar i telefonen.');
  }

  async function hamta() {
    try {
      const r = await fetch('/api/supply/inkop', { headers: { Authorization: 'Inkop ' + jeton }, cache: 'no-store' });
      if (r.status === 401) { glomJeton(); return; }
      const j = await r.json();
      if (!r.ok) { setInfo(j.error || 'Fel ' + r.status); return; }
      setLista(j);
      localStorage.setItem('sc_inkop_lista', JSON.stringify(j));
    } catch {
      const sparad = localStorage.getItem('sc_inkop_lista');
      if (sparad) { setLista(JSON.parse(sparad)); setInfo('Offline: senast hämtade lista visas.'); }
    }
  }

  async function skicka() {
    const tok = localStorage.getItem(CLE_JETON);
    const f = lireFile(localStorage.getItem(CLE_FILE));
    if (!tok || !f.length) return;
    try {
      const r = await fetch('/api/supply/inkop', { method: 'POST', headers: { Authorization: 'Inkop ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ saisies: f }) });
      if (r.status === 401) { glomJeton(); return; }
      const j = await r.json();
      if (!r.ok) { setInfo(j.error || 'Fel ' + r.status); return; }
      const refuserade = new Set((j.refusees || []).map((x: any) => x.cleClient));
      const bekraftade = (j.cles_acceptees || []).filter((c: string) => !refuserade.has(c));
      spara(retirerConfirmees(f, bekraftade));
      setInfo(`Skickat: ${j.recues} nya, ${j.doublons} redan mottagna${j.refusees?.length ? `, ${j.refusees.length} väntar (${j.refusees[0].erreur})` : ''}.`);
    } catch { setInfo('Ingen anslutning: sparat i telefonen, skickas senare.'); }
  }

  async function skickaKvitton() {
    const tok = localStorage.getItem(CLE_JETON);
    const k = lireJson<Kvitto[]>(CLE_KVITTON, []);
    if (!tok || !k.length) return;
    const kvar: Kvitto[] = [];
    for (const x of k) {
      try {
        const r = await fetch('/api/supply/inkop/kvitto', { method: 'POST', headers: { Authorization: 'Inkop ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(x) });
        // Jeton refusé : on garde tous les tickets restants, on oublie le jeton et la liste.
        if (r.status === 401) { sparaKvitton(k); glomJeton(); return; }
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { kvar.push(x); setInfo(j.error || 'Kvitto: fel ' + r.status); }
      } catch { kvar.push(x); }
    }
    sparaKvitton(kvar);
    if (!kvar.length) setInfo('Kvitton skickade.');
  }

  function registrera(t: SaisieLocale['type'], v: number | null, opts: { ean?: string | null; productId?: string | null } = {}) {
    const saisie: SaisieLocale = {
      cleClient: nouvelleCle(n => crypto.getRandomValues(new Uint8Array(n))), type: t, ean: opts.ean ?? null, productId: opts.productId ?? null,
      valeur: v, unite: UNITE_PAR_TYPE[t], saisieLe: new Date().toISOString(),
    };
    spara(ajouter(lireFile(localStorage.getItem(CLE_FILE)), saisie));
    const d = lireJson<Dag>(CLE_DAG, { jour: '', saisies: [] });
    sparaDag({ jour: idag(), saisies: [...(d.jour === idag() ? d.saisies : []), saisie] });
    if (navigator.onLine) skicka();
  }

  function lagg() {
    const v = varde.trim() ? Number(varde.replace(',', '.')) : null;
    if (typ !== 'indisponible' && (v === null || !Number.isFinite(v) || v < 0)) { setInfo('Ange ett giltigt värde.'); return; }
    if (ean && !/^\d{8,14}$/.test(ean)) { setInfo('EAN: 8–14 siffror.'); return; }
    if (typ === 'substitution' && (!produkt || !ean)) { setInfo('Ersättning: välj varan i listan och skanna ersättarens EAN.'); return; }
    registrera(typ, typ === 'indisponible' ? null : v, { ean: ean || null, productId: produkt });
    setVarde(''); setEan(''); setProdukt(null);
    setInfo('Sparat.');
  }

  function stoppaKamera() {
    strom.current?.getTracks().forEach(t => t.stop());
    strom.current = null;
    setSkannar(false);
  }

  async function skanna() {
    const BD = (window as any).BarcodeDetector;
    if (!BD) { setInfo('Kameraskanning stöds inte i den här webbläsaren – skriv EAN-koden.'); return; }
    try {
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      strom.current = st;
      setSkannar(true);
      await new Promise(r => setTimeout(r, 50));
      if (!video.current) { stoppaKamera(); return; }
      video.current.srcObject = st;
      await video.current.play();
      const det = new BD({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      const borjan = Date.now();
      const leta = async () => {
        if (!strom.current || !video.current) return;
        const koder = await det.detect(video.current).catch(() => []);
        const kod = koder.find((k: any) => /^\d{8,14}$/.test(k.rawValue))?.rawValue;
        if (kod) {
          stoppaKamera();
          setEan(kod);
          const rad = (lista?.lignes || []).find((l: any) => l.ean === kod);
          if (rad && typ !== 'substitution') { setProdukt(rad.product_id); setInfo(`Hittad: ${rad.nom}`); }
          else if (typ !== 'substitution') { setProdukt(null); setInfo('EAN ' + kod + ' finns inte på listan (nyhet?).'); }
          return;
        }
        if (Date.now() - borjan > 30_000) { stoppaKamera(); setInfo('Ingen streckkod hittad.'); return; }
        setTimeout(leta, 250);
      };
      leta();
    } catch { stoppaKamera(); setInfo('Kameran kunde inte startas.'); }
  }

  async function fotaKvitto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    const kr = Number(kvittoKr.replace(',', '.'));
    if (!f) return;
    if (!(kr > 0)) { setInfo('Ange kvittots totalbelopp (kr) först.'); return; }
    try {
      const photo = await reduire(f);
      const saisie: SaisieLocale = { cleClient: nouvelleCle(n => crypto.getRandomValues(new Uint8Array(n))), type: 'kvitto', ean: null, productId: null, valeur: kr, unite: 'sek', saisieLe: new Date().toISOString() };
      sparaKvitton([...lireJson<Kvitto[]>(CLE_KVITTON, []), { saisie, photo }]);
      const d = lireJson<Dag>(CLE_DAG, { jour: '', saisies: [] });
      sparaDag({ jour: idag(), saisies: [...(d.jour === idag() ? d.saisies : []), saisie] });
      setKvittoKr('');
      if (navigator.onLine) skickaKvitton(); else setInfo('Kvitto sparat, skickas när du har nät.');
    } catch { setInfo('Bilden kunde inte läsas.'); }
  }

  if (!jeton) return <main style={s.sida}><h1>Inköpslista</h1><p>Öppna länken du fick av butiken för att aktivera telefonen.</p></main>;

  const rader: any[] = lista?.lignes || [];
  const b = bilanTournee(dag.saisies, rader.map(l => ({ product_id: l.product_id, quantite: l.quantite, enveloppe: l.enveloppe, prix_max_sek: l.prix_max_sek, ean: l.ean })));
  const status = new Map(b.lignes.map(l => [l.product_id, l]));
  const valdRad = rader.find(l => l.product_id === produkt);

  return (
    <main style={s.sida}>
      <h1 style={{ fontSize: 22, margin: '4px 0 10px' }}>Inköpslista</h1>
      {info && <p style={{ background: '#EEF4EC', padding: 8, borderRadius: 8 }} role="status">{info}</p>}

      <section style={s.kort}>
        {!lista?.liste ? <p>Ingen godkänd lista just nu.</p> : (
          <>
            <p style={{ marginTop: 0, color: '#6E6459' }}>Lista nr {lista.liste.id} · {b.klara} klara, {b.kvar} kvar</p>
            {rader.map((l: any) => {
              const st: any = status.get(l.product_id);
              const [prio, farg] = PRIO[l.enveloppe] || ['', '#5A5248'];
              return (
                <div key={l.product_id} style={{ padding: '8px 0', borderBottom: '1px solid #F1EDE7', opacity: st?.statut === 'klar' ? 0.55 : 1 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    {l.image && <img src={l.image} alt="" width={48} height={48} style={{ objectFit: 'cover', borderRadius: 6 }} />}
                    <div style={{ flex: 1 }}>
                      <b>{l.quantite} × {l.nom}</b> {prio && <span style={{ fontSize: 12, color: farg, border: `1px solid ${farg}`, borderRadius: 6, padding: '1px 5px', marginLeft: 4 }}>{prio}</span>}
                      <div style={{ fontSize: 13, color: '#6E6459' }}>
                        {l.prix_habituel_sek !== null ? `Vanligt ≈ ${l.prix_habituel_sek} kr · max ${l.prix_max_sek} kr` : 'Pris okänt'}{l.ean ? ` · EAN ${l.ean}` : ''}
                      </div>
                      <div style={{ fontSize: 13 }}>
                        {STATUT[st?.statut || 'kvar']}{st?.achete ? ` · köpt ${st.achete}` : ''}{st?.prix !== null && st?.prix !== undefined ? ` · ${st.prix} kr` : ''}
                        {st?.auDessusMax && <b style={{ color: '#B42318' }}> · över maxpris, köp inte utan att fråga</b>}
                        {st?.substitutionEan && ` · ersatt av ${st.substitutionEan}`}
                      </div>
                    </div>
                  </div>
                  <div style={{ ...s.rad, flexWrap: 'wrap' }}>
                    <button style={s.liten} onClick={() => registrera('achat', st?.reste || l.quantite, { productId: l.product_id, ean: l.ean })}>Köpt {st?.reste || l.quantite}</button>
                    <button style={s.liten} onClick={() => { setProdukt(l.product_id); setEan(l.ean || ''); setTyp('prix'); }}>Pris</button>
                    <button style={s.liten} onClick={() => registrera('indisponible', null, { productId: l.product_id, ean: l.ean })}>Slut</button>
                    <button style={s.liten} onClick={() => { setProdukt(l.product_id); setEan(''); setTyp('substitution'); setInfo('Skanna ersättarens streckkod och ange priset.'); }}>Ersätt</button>
                  </div>
                </div>
              );
            })}
          </>
        )}
        <button style={{ ...s.knapp, background: '#5A5248' }} onClick={hamta}>Uppdatera listan</button>
      </section>

      <section style={s.kort}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>Registrera</h2>
        {valdRad && <p style={{ margin: '0 0 6px' }}>Vara: <b>{valdRad.nom}</b> <button style={s.liten} onClick={() => setProdukt(null)}>×</button></p>}
        <select style={s.falt} value={typ} onChange={e => setTyp(e.target.value as SaisieLocale['type'])}>
          <option value="prix">Pris (kr)</option>
          <option value="achat">Köpt (antal)</option>
          <option value="indisponible">Slut i butiken</option>
          <option value="substitution">Ersättning (EAN + pris kr)</option>
          <option value="nouveaute">Nyhet (pris kr)</option>
        </select>
        <div style={s.rad}>
          <input style={{ ...s.falt, flex: 1 }} inputMode="numeric" placeholder="EAN (streckkod)" value={ean} onChange={e => setEan(e.target.value.replace(/\D/g, ''))} />
          <button style={{ ...s.liten, minWidth: 90 }} onClick={skannar ? stoppaKamera : skanna}>{skannar ? 'Stoppa' : 'Skanna'}</button>
        </div>
        {skannar && <video ref={video} playsInline muted style={{ width: '100%', borderRadius: 10, marginTop: 8, background: '#000' }} />}
        {typ !== 'indisponible' && <input style={{ ...s.falt, marginTop: 8 }} inputMode="decimal" placeholder={typ === 'achat' ? 'Antal' : 'Pris (kr)'} value={varde} onChange={e => setVarde(e.target.value)} />}
        <button style={s.knapp} onClick={lagg}>Spara</button>
      </section>

      <section style={s.kort}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>Paket och resa</h2>
        <Snabb etikett="Paket (kg)" onSpara={v => registrera('colis', v)} />
        <Snabb etikett="Körda km" onSpara={v => registrera('kilometrage', v)} />
        <Snabb etikett="Tid (minuter)" onSpara={v => registrera('temps', v)} />
        <Snabb etikett="Utlägg (kr, t.ex. parkering)" onSpara={v => registrera('frais', v)} />
        <div style={{ marginTop: 10, fontSize: 15, lineHeight: 1.6 }}>
          Paket: <b>{b.colisSaisis}</b> ({b.kg} kg, minst {b.colisMinimum} à 29 kg){b.tropLourds > 0 && <b style={{ color: '#B42318' }}> · {b.tropLourds} paket över 29 kg</b>}<br />
          Resa: {b.km} km · {b.minutes} min · utlägg {b.fraisSek} kr · kvitton {b.kvittonSek} kr<br />
          Ersättning (preliminär): {b.remunerationSek} kr + milersättning {b.kilometrageSek} kr + utlägg {b.fraisSek} kr = <b>{b.totalPreliminaireSek} kr</b>
          <div style={{ fontSize: 12, color: '#6E6459' }}>Preliminärt. Butiken bekräftar beloppet; appen betalar ingenting.</div>
        </div>
      </section>

      <section style={s.kort}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>Kvitto</h2>
        <input style={s.falt} inputMode="decimal" placeholder="Totalbelopp (kr)" value={kvittoKr} onChange={e => setKvittoKr(e.target.value)} />
        <label style={{ ...s.knapp, display: 'block', textAlign: 'center', boxSizing: 'border-box' }}>
          Fota kvittot
          <input type="file" accept="image/*" capture="environment" onChange={fotaKvitto} style={{ display: 'none' }} />
        </label>
        {kvitton.length > 0 && <p style={{ marginBottom: 0 }}>Kvitton som väntar: <b>{kvitton.length}</b> <button style={s.liten} onClick={skickaKvitton}>Skicka</button></p>}
      </section>

      <section style={s.kort}>
        <p style={{ margin: 0 }}>Väntar på att skickas: <b>{fil.length}</b></p>
        {fil.length > 0 && <button style={s.knapp} onClick={skicka}>Skicka nu</button>}
      </section>
    </main>
  );
}

function Snabb({ etikett, onSpara }: { etikett: string; onSpara: (v: number) => void }) {
  const [v, setV] = useState('');
  return (
    <div style={s.rad}>
      <input style={{ ...s.falt, flex: 1 }} inputMode="decimal" placeholder={etikett} aria-label={etikett} value={v} onChange={e => setV(e.target.value)} />
      <button style={{ ...s.liten, minWidth: 90 }} onClick={() => {
        const n = Number(v.replace(',', '.'));
        if (Number.isFinite(n) && n > 0) { onSpara(n); setV(''); }
      }}>Lägg till</button>
    </div>
  );
}
