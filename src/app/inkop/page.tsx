'use client';
import { useEffect, useState } from 'react';
import { ajouter, lireFile, nouvelleCle, retirerConfirmees, type SaisieLocale, UNITE_PAR_TYPE } from '@/lib/supply/inkop/file';

/* ═══════════════════════════════════════════════════════════════
   INKÖPSASSISTENT (S08) — page téléphone pour la personne qui achète
   en Suède. Suédois d'abord. Accès par jeton « Inkop » (30 jours,
   révocable), reçu dans le fragment du lien (#t=…) puis gardé dans le
   téléphone. Aucune donnée client, aucun accès au back-office.
   Les saisies attendent hors connexion et partent quand le réseau revient.
   ═══════════════════════════════════════════════════════════════ */

const CLE_JETON = 'sc_inkop_jeton';
const CLE_FILE = 'sc_inkop_file';

const TYPES: Array<[SaisieLocale['type'], string]> = [
  ['prix', 'Pris (kr)'], ['indisponible', 'Slut i butiken'], ['nouveaute', 'Nyhet (pris kr)'], ['achat', 'Köpt (antal)'],
  ['colis', 'Paket (kg)'], ['kilometrage', 'Körda km'], ['temps', 'Tid (minuter)'],
];

const s = {
  sida: { fontFamily: 'system-ui, sans-serif', maxWidth: 560, margin: '0 auto', padding: 14, color: '#1C2028' } as React.CSSProperties,
  kort: { background: '#fff', border: '1px solid #E7E1D8', borderRadius: 12, padding: 12, marginBottom: 12 } as React.CSSProperties,
  falt: { width: '100%', fontSize: 17, padding: 10, border: '1px solid #E1DBD2', borderRadius: 10, minHeight: 48, boxSizing: 'border-box' } as React.CSSProperties,
  knapp: { width: '100%', fontSize: 17, padding: 12, borderRadius: 10, border: 'none', background: '#1C2028', color: '#fff', minHeight: 48, marginTop: 8 } as React.CSSProperties,
};

export default function Inkop() {
  const [jeton, setJeton] = useState<string | null>(null);
  const [lista, setLista] = useState<any>(null);
  const [fil, setFil] = useState<SaisieLocale[]>([]);
  const [info, setInfo] = useState('');
  const [typ, setTyp] = useState<SaisieLocale['type']>('prix');
  const [ean, setEan] = useState('');
  const [varde, setVarde] = useState('');
  const [produkt, setProdukt] = useState<string | null>(null);

  useEffect(() => {
    // Jeton reçu dans le fragment : rangé dans le téléphone, puis effacé de l'adresse.
    const m = window.location.hash.match(/t=([^&]+)/);
    if (m) {
      localStorage.setItem(CLE_JETON, decodeURIComponent(m[1]));
      history.replaceState(null, '', window.location.pathname);
    }
    setJeton(localStorage.getItem(CLE_JETON));
    setFil(lireFile(localStorage.getItem(CLE_FILE)));
    const enLigne = () => skicka();
    window.addEventListener('online', enLigne);
    return () => window.removeEventListener('online', enLigne);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (jeton) hamta(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [jeton]);

  const spara = (f: SaisieLocale[]) => { setFil(f); localStorage.setItem(CLE_FILE, JSON.stringify(f)); };

  async function hamta() {
    try {
      const r = await fetch('/api/supply/inkop', { headers: { Authorization: 'Inkop ' + jeton }, cache: 'no-store' });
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
      const j = await r.json();
      if (!r.ok) { setInfo(j.error || 'Fel ' + r.status); return; }
      const refuserade = new Set((j.refusees || []).map((x: any) => x.cleClient));
      const bekraftade = (j.cles_acceptees || []).filter((c: string) => !refuserade.has(c));
      spara(retirerConfirmees(f, bekraftade));
      setInfo(`Skickat: ${j.recues} nya, ${j.doublons} redan mottagna${j.refusees?.length ? `, ${j.refusees.length} fel` : ''}.`);
    } catch { setInfo('Ingen anslutning: sparat i telefonen, skickas senare.'); }
  }

  function lagg() {
    const v = varde.trim() ? Number(varde.replace(',', '.')) : null;
    if (typ !== 'indisponible' && (v === null || !Number.isFinite(v) || v < 0)) { setInfo('Ange ett giltigt värde.'); return; }
    if (ean && !/^\d{8,14}$/.test(ean)) { setInfo('EAN: 8–14 siffror.'); return; }
    const saisie: SaisieLocale = {
      cleClient: nouvelleCle(n => crypto.getRandomValues(new Uint8Array(n))), type: typ, ean: ean || null, productId: produkt,
      valeur: typ === 'indisponible' ? null : v, unite: UNITE_PAR_TYPE[typ], saisieLe: new Date().toISOString(),
    };
    spara(ajouter(fil, saisie));
    setVarde(''); setEan(''); setProdukt(null);
    setInfo('Sparat.');
    if (navigator.onLine) skicka();
  }

  if (!jeton) return <main style={s.sida}><h1>Inköpslista</h1><p>Öppna länken du fick av butiken för att aktivera telefonen.</p></main>;

  return (
    <main style={s.sida}>
      <h1 style={{ fontSize: 22 }}>Inköpslista</h1>
      {info && <p style={{ background: '#EEF4EC', padding: 8, borderRadius: 8 }}>{info}</p>}
      <section style={s.kort}>
        {!lista?.liste ? <p>Ingen godkänd lista just nu.</p> : (
          <>
            <p style={{ marginTop: 0, color: '#6E6459' }}>Lista nr {lista.liste.id}</p>
            {(lista.lignes || []).map((l: any) => (
              <div key={l.product_id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid #F1EDE7' }}>
                {l.image && <img src={l.image} alt="" width={48} height={48} style={{ objectFit: 'cover', borderRadius: 6 }} />}
                <div style={{ flex: 1 }}>
                  <b>{l.quantite} × {l.nom}</b>
                  <div style={{ fontSize: 13, color: '#6E6459' }}>
                    {l.prix_habituel_sek !== null ? `Vanligt pris ≈ ${l.prix_habituel_sek} kr · max ${l.prix_max_sek} kr` : 'Pris okänt'}{l.ean ? ` · EAN ${l.ean}` : ''}
                  </div>
                </div>
                <button style={{ ...s.knapp, width: 'auto', marginTop: 0, padding: '8px 12px' }} onClick={() => { setProdukt(l.product_id); setEan(l.ean || ''); setTyp('prix'); }}>Pris</button>
              </div>
            ))}
          </>
        )}
        <button style={{ ...s.knapp, background: '#5A5248' }} onClick={hamta}>Uppdatera listan</button>
      </section>
      <section style={s.kort}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>Registrera</h2>
        <select style={s.falt} value={typ} onChange={e => setTyp(e.target.value as SaisieLocale['type'])}>
          {TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input style={{ ...s.falt, marginTop: 8 }} inputMode="numeric" placeholder="EAN (streckkod)" value={ean} onChange={e => setEan(e.target.value.replace(/\D/g, ''))} />
        {typ !== 'indisponible' && <input style={{ ...s.falt, marginTop: 8 }} inputMode="decimal" placeholder="Värde" value={varde} onChange={e => setVarde(e.target.value)} />}
        <button style={s.knapp} onClick={lagg}>Spara</button>
      </section>
      <section style={s.kort}>
        <p style={{ margin: 0 }}>Väntar på att skickas: <b>{fil.length}</b></p>
        {fil.length > 0 && <button style={s.knapp} onClick={skicka}>Skicka nu</button>}
      </section>
    </main>
  );
}
