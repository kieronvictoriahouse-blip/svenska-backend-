import { NextRequest } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { jetonRetourValide } from './config';

/* Accès aux routes du connecteur : un admin connecté, ou la tâche Claude
   qui porte le jeton du connecteur (Bearer). La tâche tourne sur le PC
   de la boutique, sans session admin : c'est elle qui relance les envois
   et relève l'état d'Odoo. */
export async function jetonConnecteur(req: NextRequest): Promise<boolean> {
  const h = req.headers.get('authorization') || '';
  return h.startsWith('Bearer ') && await jetonRetourValide(h.slice(7).trim());
}

export async function adminOuConnecteur(req: NextRequest): Promise<boolean> {
  return await jetonConnecteur(req) || !!(await requireAuth(req));
}
