import { S } from '../schema';
import type { Outil } from '../types';
import { ErreurOutil } from '../types';
import { dansLaPeriode } from '@/lib/promo';
import { jourParis, lu, UUID_RE } from './communs';
import { controleNote } from './memoire';

/* Lot 7 — publications sociales, PRÉPARATION SEULEMENT.
   Aucune connexion Meta (accès sensible, accord du titulaire requis) :
   l'assistant prépare le texte, le visuel attendu et la date souhaitée ;
   la proposition apparaît dans Réglages → Assistants IA / MCP, et c'est
   le titulaire qui publie lui-même. Rien ne part d'ici. */

const PLATEFORMES = ['instagram', 'facebook'] as const;
const PAR_JOUR = 10;

/** Un code promo cité doit exister et être actif : jamais de code inventé. */
const CODE_CITE = /\b(?:code|kod|promo)\s*:?\s*([A-Z0-9][A-Z0-9_-]{2,29})\b/gi;

export const outilsSocial: Outil[] = [
  {
    nom: 'social_preparer_publication',
    titre: 'Préparer une publication Instagram ou Facebook (le titulaire publie)',
    domaine: 'croissance',
    niveau: 2,
    lectureSeule: false,
    description: 'Prépare une publication sociale : texte, hashtags, visuel attendu, produits mis en avant, date souhaitée. Elle est rangée dans les propositions des assistants (Réglages → Assistants IA / MCP) ; RIEN n’est publié : il n’y a aucune connexion Meta, le titulaire publie lui-même. Un code promo cité doit exister et être actif. Ni e-mail, ni téléphone, ni secret. Les prix cités sont à vérifier sur la fiche le jour de la publication.',
    entree: S.objet({
      plateforme: S.choix('Plateforme', [...PLATEFORMES]),
      texte: S.texte('Texte de la publication', 2200, { minLength: 10 }),
      hashtags: S.liste('Hashtags (sans #)', S.texte('Hashtag', 40, { pattern: '^[A-Za-z0-9_åäöÅÄÖéèàçÉ]{2,40}$' }), 30),
      visuel: S.texte('Visuel attendu (description pour la personne qui le fait)', 400, { minLength: 3 }),
      produits: S.liste('Produits mis en avant (identifiants)', S.texte('Identifiant produit', 36, { pattern: '^[0-9a-fA-F-]{36}$' }), 10),
      date_souhaitee: S.date('Date de publication souhaitée'),
    }, ['plateforme', 'texte', 'visuel']),
    async executer(ctx, a) {
      // Hashtags compris (contre-audit Conversion) : un numéro ou une adresse s'y écrit aussi.
      const motif = controleNote(`${a.texte}\n${a.visuel}\n${((a.hashtags as string[]) || []).join(' ')}`);
      if (motif) throw new ErreurOutil(`La publication contient ${motif} : la reformuler sans.`, 'refuse');
      const jour = jourParis(ctx.maintenant);  // jour de Paris : à 0 h 30 le 9, le 9 n'est pas « passé »
      if (a.date_souhaitee && a.date_souhaitee < jour) throw new ErreurOutil('Date souhaitée passée.');
      // Codes promo cités : ils doivent exister et être utilisables aujourd'hui (même règle que le checkout).
      const codes = Array.from(new Set(Array.from(String(a.texte).matchAll(CODE_CITE)).map(m => m[1].toUpperCase())));
      if (codes.length) {
        const r = (lu(await ctx.db.from('promo_codes').select('code, is_active, valid_from, valid_until, max_uses, used_count').in('code', codes), 'codes promo') as any[]) || [];
        const utilisable = (c: any) => c.is_active === true && dansLaPeriode(c, ctx.maintenant) === 'ok' && !(c.max_uses && (Number(c.used_count) || 0) >= Number(c.max_uses));
        const valides = new Set(r.filter(utilisable).map(c => String(c.code).toUpperCase()));
        const inconnus = codes.filter(c => !valides.has(c));
        if (inconnus.length) throw new ErreurOutil(`Code promo cité inconnu ou inactif : ${inconnus.join(', ')}. Ne citer qu’un code existant et actif (ou le créer d’abord, avec confirmation).`, 'refuse');
      }
      const ids = Array.from(new Set(((a.produits as string[]) || []).map(x => x.toLowerCase())));
      if (ids.some(x => !UUID_RE.test(x))) throw new ErreurOutil('Identifiant produit invalide.');
      let produits: Array<{ id: string; nom: string }> = [];
      if (ids.length) {
        const r = (lu(await ctx.db.from('products').select('id, name_fr, is_active').in('id', ids), 'produits') as any[]) || [];
        const actifs = new Map(r.filter(p => p.is_active).map(p => [String(p.id).toLowerCase(), p.name_fr]));
        const absents = ids.filter(x => !actifs.has(x));
        if (absents.length) throw new ErreurOutil(`Produit introuvable ou retiré de la vente : ${absents.join(', ')}.`, 'refuse');
        produits = ids.map(id => ({ id, nom: String(actifs.get(id)) }));
      }
      if (!(await ctx.magasin.compter('social:' + ctx.acteur.userId, 86_400, PAR_JOUR))) throw new ErreurOutil(`${PAR_JOUR} publications préparées aujourd’hui : la suite demain.`, 'refuse');
      const p = await ctx.magasin.creerProposition({
        type: 'publication_sociale',
        titre: `${a.plateforme === 'instagram' ? 'Instagram' : 'Facebook'}${a.date_souhaitee ? ` — ${a.date_souhaitee}` : ''} — ${String(a.texte).replace(/\s+/g, ' ').slice(0, 120)}`.slice(0, 200),
        contenu: { plateforme: a.plateforme, texte: a.texte, hashtags: a.hashtags || [], visuel: a.visuel, produits, date_souhaitee: a.date_souhaitee ?? null, codes_cites: codes },
        user_id: ctx.acteur.userId, client_id: ctx.acteur.clientId,
      });
      return {
        donnees: { proposition_id: p.id, statut: 'préparée, non publiée', produits, codes_cites: codes },
        statut_donnees: 'sans_objet',
        sources: ['mcp.propositions', ...(codes.length ? ['public.promo_codes'] : []), ...(ids.length ? ['public.products'] : [])],
        avertissements: ['Rien n’est publié : le titulaire publie lui-même depuis Instagram ou Facebook.', 'Vérifier les prix cités sur la fiche le jour de la publication.'],
      };
    },
  },
];
