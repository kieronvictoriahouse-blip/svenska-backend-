import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { LIBELLES_NIVEAU, type ConfigMcp } from './config';
import { json, pageErreur } from './http-oauth';
import { decider, infosDemande } from './oauth';
import { acteurInterne } from './pont-contexte';
import type { Magasin } from './types';

/* ═══════════════════════════════════════════════════════════════════
   Écran de consentement OAuth (/api/mcp/oauth/autoriser)

   GET  : page autonome, sans donnée. Elle lit la session du back-office
          (sd_admin_token, même origine) et appelle le POST avec ce jeton.
          Pas de session : lien pour se connecter dans un autre onglet,
          puis « Réessayer ». Aucun mot de passe ne passe par cette page.
   POST : { op: 'infos' | 'decider', demande, accepte?, niveau? }, jeton
          Bearer admin OBLIGATOIRE (le cookie ne suffit pas : un site tiers
          ne peut pas lire le jeton, donc ne peut pas forger la décision),
          même origine exigée.
   La page interdit l'affichage en cadre (anti « clickjacking »).
   ═══════════════════════════════════════════════════════════════════ */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function pageConsentement(req: Request, c: ConfigMcp): Response {
  if (!c.actif) return new Response(null, { status: 404 });
  const demande = new URL(req.url).searchParams.get('demande') || '';
  if (!UUID.test(demande)) return pageErreur('Demande invalide. Relancer la connexion depuis l’assistant.');
  const nonce = randomBytes(16).toString('base64');
  const niveaux = JSON.stringify(LIBELLES_NIVEAU);
  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Autoriser un assistant — Swedish Cravings</title>
<style nonce="${nonce}">
body{font-family:system-ui,-apple-system,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem;color:#1f2937;line-height:1.5}
h1{font-size:1.3rem;margin:0 0 1rem}.carte{border:1px solid #e5e7eb;border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}
.att{background:#fff7ed;border-color:#fdba74}label{display:block;margin:.4rem 0}button{font:inherit;padding:.65rem 1.1rem;border-radius:8px;border:1px solid #d1d5db;background:#fff;cursor:pointer;min-height:44px}
.ok{background:#1d4ed8;color:#fff;border-color:#1d4ed8}.actions{display:flex;gap:.75rem;flex-wrap:wrap;margin-top:1rem}.petit{font-size:.875rem;color:#6b7280}a{color:#1d4ed8}
</style></head><body>
<h1>Autoriser un assistant IA</h1>
<div id="zone"><p>Chargement…</p></div>
<script nonce="${nonce}">
(function(){
  var demande=${JSON.stringify(demande)}, NIV=${niveaux};
  var zone=document.getElementById('zone');
  function el(t,a,txt){var e=document.createElement(t);for(var k in a)e.setAttribute(k,a[k]);if(txt!=null)e.textContent=txt;return e;}
  function jeton(){try{return localStorage.getItem('sd_admin_token')||'';}catch(e){return '';}}
  function appeler(corps){return fetch('/api/mcp/oauth/autoriser',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+jeton()},body:JSON.stringify(corps),credentials:'omit'}).then(function(r){return r.json().then(function(j){return {s:r.status,j:j};});});}
  function message(t,att){zone.textContent='';var d=el('div',{'class':'carte'+(att?' att':'')});d.appendChild(el('p',{},t));zone.appendChild(d);}
  function connexion(){
    zone.textContent='';var d=el('div',{'class':'carte att'});
    d.appendChild(el('p',{},'Connectez-vous d’abord au back-office avec votre propre compte (onglet séparé), puis revenez ici.'));
    var a=el('a',{href:'/login',target:'_blank',rel:'noopener'},'Ouvrir la connexion au back-office');d.appendChild(a);
    var b=el('div',{'class':'actions'});var r=el('button',{type:'button','class':'ok'},'J’ai fini — réessayer');r.onclick=charger;b.appendChild(r);d.appendChild(b);zone.appendChild(d);
  }
  function afficher(i){
    zone.textContent='';var d=el('div',{'class':'carte'});
    d.appendChild(el('p',{},'« '+i.client.nom+' » ('+i.client.assistant+', retour vers '+i.client.retour+') demande l’accès au back-office au nom de : '+i.profil+'.'));
    var max=Math.min(i.niveau_demande,i.niveau_max);
    d.appendChild(el('p',{'class':'petit'},'Choisissez le niveau accordé (au plus '+max+' — '+NIV[max]+'). Les actions sensibles devront toujours être confirmées.'));
    for(var n=1;n<=max;n++){var l=el('label');var r=el('input',{type:'radio',name:'niveau',value:String(n)});if(n===1)r.checked=true;l.appendChild(r);l.appendChild(document.createTextNode(' '+n+' — '+NIV[n]));d.appendChild(l);}
    if(i.finance_demandee&&i.finance_possible){
      var f=el('div',{'class':'carte att'});var lf=el('label');var cf=el('input',{type:'checkbox',id:'finance'});lf.appendChild(cf);
      lf.appendChild(document.createTextNode(' Autoriser aussi les données financières pour cet assistant : coûts d’achat, marges, contributions, trésorerie, résultats.'));
      f.appendChild(lf);f.appendChild(el('p',{'class':'petit'},'Décoché par défaut. Sans cette case, l’assistant ne voit ni coûts ni marges.'));d.appendChild(f);
    }else if(i.finance_demandee){d.appendChild(el('p',{'class':'petit'},'Données financières demandées : non accordables, votre profil n’a pas le domaine finance.'));}
    var b=el('div',{'class':'actions'});
    var oui=el('button',{type:'button','class':'ok'},'Autoriser');var non=el('button',{type:'button'},'Refuser');
    oui.onclick=function(){decider(true);};non.onclick=function(){decider(false);};
    b.appendChild(oui);b.appendChild(non);d.appendChild(b);
    d.appendChild(el('p',{'class':'petit'},'Révocation à tout moment : Paramètres → Assistants IA / MCP. Demande valable jusqu’à '+new Date(i.expire_le).toLocaleTimeString('fr-FR')+'.'));
    zone.appendChild(d);
  }
  function decider(accepte){
    var c=document.querySelector('input[name=niveau]:checked');var n=c?Number(c.value):1;
    var cf=document.getElementById('finance');var fin=!!(cf&&cf.checked);
    Array.prototype.forEach.call(document.querySelectorAll('button'),function(b){b.disabled=true;});
    appeler({op:'decider',demande:demande,accepte:accepte,niveau:n,finance:fin}).then(function(r){
      if(r.s===200&&r.j.redirect){window.location.replace(r.j.redirect);return;}
      if(r.s===401){connexion();return;}
      message(r.j.erreur||r.j.error||'Décision impossible.',true);
    }).catch(function(){message('Réseau indisponible.',true);});
  }
  function charger(){
    if(!jeton()){connexion();return;}
    appeler({op:'infos',demande:demande}).then(function(r){
      if(r.s===401){connexion();return;}
      if(r.s!==200||r.j.erreur){message(r.j.erreur||r.j.error||'Demande illisible.',true);return;}
      afficher(r.j);
    }).catch(function(){message('Réseau indisponible.',true);});
  }
  charger();
})();
</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export async function decisionConsentement(req: NextRequest, m: Magasin, c: ConfigMcp): Promise<Response> {
  if (!c.actif || !c.origine) return new Response(null, { status: 404 });
  // Même origine obligatoire, et jeton Bearer (jamais le seul cookie).
  const origine = req.headers.get('origin');
  const site = req.headers.get('sec-fetch-site');
  if ((origine && origine !== c.origine) || (site && site !== 'same-origin')) return json({ erreur: 'Origine refusée' }, 403);
  if (!(req.headers.get('authorization') || '').startsWith('Bearer ')) return json({ erreur: 'Connexion requise' }, 401);
  if (acteurInterne(req)) return json({ erreur: 'Refusé' }, 403);
  const user = await requireAuth(req);
  if (!user) return json({ erreur: 'Connexion requise' }, 401);

  let corps: any;
  try { corps = await req.json(); } catch { return json({ erreur: 'JSON invalide' }, 400); }
  const demande = String(corps?.demande || '');
  if (!UUID.test(demande)) return json({ erreur: 'Demande invalide' }, 400);
  if (!(await m.compter('consentement:' + user.id, 600, 30))) return json({ erreur: 'Trop de tentatives' }, 429);

  if (corps.op === 'infos') {
    const i = await infosDemande(m, demande, user.id);
    return json(i, 'erreur' in i ? 409 : 200);
  }
  if (corps.op === 'decider') {
    const finance = corps.finance === true;
    const r = await decider(m, demande, user.id, corps.accepte === true, Number(corps.niveau), c, finance);
    await m.journaliser({ user_id: user.id, client_id: null, methode: 'oauth/consentement', outil: null, niveau: corps.accepte === true ? Math.trunc(Number(corps.niveau)) || null : null, resultat: r.redirect && corps.accepte === true ? 'ok' : 'refuse', duree_ms: null, octets: null, detail: r.erreur ? r.erreur.slice(0, 300) : (corps.accepte === true ? (finance ? 'accordé, avec données financières' : 'accordé, sans données financières') : 'refusé par la personne') });
    return r.redirect ? json({ redirect: r.redirect }) : json({ erreur: r.erreur }, 409);
  }
  return json({ erreur: 'Opération inconnue' }, 400);
}
