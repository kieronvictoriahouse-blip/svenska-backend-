import { supabaseAdmin } from '@/lib/supabase';

type Trace = { etat: 'done' | 'sending' | 'review'; valeur?: unknown };
export type JobPaiement = {
  order_id: string;
  is_test: boolean;
  paid_at: string;
  lease_id: string;
  steps: Record<string, Trace>;
  tries: number;
};

export async function publierPaiement(
  identite: { order: string; attempt: string; session: string; isTest: boolean },
  donnees: Record<string, unknown>,
  promo: string | null,
) {
  const { data, error } = await supabaseAdmin.rpc('conversion_commit_paid_order', {
    p_order: identite.order, p_attempt: identite.attempt, p_session: identite.session,
    p_test: identite.isTest, p_data: donnees, p_promo: promo,
  });
  if (error) throw new Error('Transition durable indisponible');
  return data === true;
}

/**
 * Un effet réconciliable peut être rejoué après perte du bail. Pour un effet
 * externe sans preuve de déduplication, une réponse perdue demande une revue.
 */
export class SuiviPaiement {
  private readonly steps: Record<string, Trace>;
  private readonly erreurs = new Set<string>();

  constructor(readonly job: JobPaiement) {
    this.steps = { ...job.steps };
  }

  private async ecrire(update: Record<string, unknown>) {
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin.from('conversion_payment_jobs')
      .update({ ...update, updated_at: now })
      .eq('order_id', this.job.order_id).eq('lease_id', this.job.lease_id).gt('lease_until', now)
      .select('order_id').maybeSingle();
    if (error || !data) throw new Error('Bail du traitement indisponible');
  }

  private async noter(nom: string, trace: Trace) {
    const steps = { ...this.steps, [nom]: trace };
    await this.ecrire({ steps });
    this.steps[nom] = trace;
  }

  signaler(nom: string) {
    this.erreurs.add(nom);
  }

  async etape<T>(nom: string, action: () => Promise<T>, options: { externe?: boolean; resultat?: boolean } = {}): Promise<T | undefined> {
    const avant = this.steps[nom];
    if (avant?.etat === 'done') return avant.valeur as T | undefined;
    if (avant?.etat === 'review') return undefined;
    if (options.externe && avant?.etat === 'sending') {
      await this.noter(nom, { etat: 'review' });
      return undefined;
    }
    if (options.externe) await this.noter(nom, { etat: 'sending' });
    let resultat: T;
    try {
      resultat = await action();
    } catch {
      if (options.externe) await this.noter(nom, { etat: 'review' });
      else this.signaler(nom);
      return undefined;
    }
    await this.noter(nom, {
      etat: 'done',
      ...(options.resultat && resultat !== undefined ? { valeur: resultat } : {}),
    });
    return resultat;
  }

  async terminer(): Promise<'done' | 'queued' | 'review'> {
    const retries = Array.from(this.erreurs);
    const externes = Object.keys(this.steps).filter(nom => this.steps[nom].etat === 'review');
    const status = retries.length && this.job.tries < 8 ? 'queued' : retries.length || externes.length ? 'review' : 'done';
    const attenteMs = Math.min(60, 2 ** (this.job.tries - 1)) * 60_000;
    await this.ecrire({
      status, lease_id: null, lease_until: null,
      next_at: new Date(Date.now() + attenteMs).toISOString(),
      last_reason: [...retries, ...externes].join(', ') || null,
    });
    return status;
  }
}

export async function prendreTravauxPaiement(isTest: boolean, limite = 4) {
  const { data, error } = await supabaseAdmin.rpc('conversion_claim_payment_jobs', { p_test: isTest, p_limit: limite });
  if (error) throw new Error('File des paiements indisponible');
  return (data ?? []) as JobPaiement[];
}
