import { getWlConfig } from '@/lib/mailer';
import { generateInvoicePdf } from '@/lib/invoice-pdf';
import { factureEmail } from '@/lib/customer-emails';
import { sendEmail } from '@/lib/email-send';
import { supabaseAdmin } from '@/lib/supabase';
import { deposerCourrielRecette } from './prestataires-recette';

export async function envoyerCourrielFacture(orderId: string): Promise<'envoye' | 'facture_absente' | 'adresse_absente'> {
  const { data: facture } = await supabaseAdmin
    .from('invoices').select('*').eq('order_id', orderId).neq('status', 'avoir')
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (!facture) return 'facture_absente';
  if (!facture.client_email) return 'adresse_absente';
  if (typeof facture.lines === 'string') facture.lines = JSON.parse(facture.lines);

  const { buffer } = await generateInvoicePdf(facture.id);
  const cfg = await getWlConfig();
  const { data: commande } = await supabaseAdmin.from('orders').select('*').eq('id', orderId).maybeSingle();
  const mail = await factureEmail(commande || {}, facture);
  const message = {
    from: cfg.smtp_from || process.env.SMTP_FROM || process.env.RESEND_FROM || 'onboarding@resend.dev',
    to: facture.client_email,
    subject: mail.sujet,
    html: mail.html,
    attachments: [{ filename: `facture-${facture.number}.pdf`, content: buffer }],
  };
  if (process.env.CONVERSION_RECIPE_MODE === '1') {
    await deposerCourrielRecette('conversion:' + orderId + ':envoi_facture', message);
  } else {
    await sendEmail(message, cfg);
  }
  return 'envoye';
}
