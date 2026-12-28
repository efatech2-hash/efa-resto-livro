import {
  formatDateTime,
  formatFCFA,
  type ClientWhatsApp,
  type Commande,
  type Etablissement,
  type Livraison,
  type MenuItem,
  type Paiement,
  type Reservation,
  type Sejour,
} from '../types/efa';
import type {AppLang} from '../i18n/I18nContext';

export interface WhatsAppClientRecord {
  id: string;
  etablissement_id: string;
  nom: string;
  telephone: string;
  normalized_phone: string;
  source: 'resto' | 'hotel' | 'livraison' | 'manuel';
  dernier_bon?: string | null;
  dernier_montant?: number | null;
  updated_at: string;
  fromDb: boolean;
}

export function normalizeWhatsAppPhone(raw: string): string {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  let clean = digits.replace(/^\+/, '').replace(/^00/, '');
  // Format local Togo (8 chiffres -> préfixe 228)
  if (/^\d{8}$/.test(clean)) {
    clean = `228${clean}`;
  }
  return clean.replace(/\D/g, '');
}

export function openWhatsAppUrl(url: string) {
  if (typeof document === 'undefined') return;
  if (!url || !url.startsWith('https://wa.me/')) return;
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function buildWhatsAppDirectUrl(phone: string, text: string): string {
  const normalized = normalizeWhatsAppPhone(phone);
  const encoded = encodeURIComponent(text);
  if (!normalized) {
    return `https://wa.me/?text=${encoded}`;
  }
  return `https://wa.me/${normalized}?text=${encoded}`;
}

export function mergeSupabaseAndOrderClients(params: {
  etabId: string;
  dbClients?: ClientWhatsApp[];
  commandes?: Commande[];
  livraisons?: Livraison[];
  paiements?: Paiement[];
  sejours?: Sejour[];
  reservations?: Reservation[];
}): WhatsAppClientRecord[] {
  const {
    etabId,
    dbClients = [],
    commandes = [],
    livraisons = [],
    paiements = [],
    sejours = [],
    reservations = [],
  } = params;
  const byPhone = new Map<string, WhatsAppClientRecord>();

  // 1. Priorité aux enregistrements réels de la table Supabase clients_whatsapp
  for (const c of dbClients) {
    const norm = normalizeWhatsAppPhone(c.numero || '');
    if (!norm) continue;
    const prev = byPhone.get(norm);
    if (!prev || new Date(c.date_creation).getTime() > new Date(prev.updated_at).getTime()) {
      byPhone.set(norm, {
        id: c.id,
        etablissement_id: c.workspace_id || etabId,
        nom: c.nom || prev?.nom || 'Client',
        telephone: `+${norm}`,
        normalized_phone: norm,
        source: c.type || 'resto',
        dernier_bon: c.dernier_bon ?? prev?.dernier_bon ?? null,
        dernier_montant: c.dernier_montant ?? prev?.dernier_montant ?? null,
        updated_at: c.date_creation,
        fromDb: true,
      });
    }
  }

  // 2. Fallback/complément dédupliqué depuis les commandes, livraisons, séjours et réservations
  const upsertFallback = (rec: {
    id: string;
    nom?: string | null;
    tel?: string | null;
    source: 'resto' | 'hotel' | 'livraison' | 'manuel';
    bon?: string | null;
    montant?: number | null;
    date: string;
  }) => {
    const norm = normalizeWhatsAppPhone(rec.tel || '');
    if (!norm || norm.length < 6) return;
    if (byPhone.has(norm)) return;
    byPhone.set(norm, {
      id: rec.id,
      etablissement_id: etabId,
      nom: (rec.nom || '').trim() || 'Client',
      telephone: `+${norm}`,
      normalized_phone: norm,
      source: rec.source,
      dernier_bon: rec.bon ?? null,
      dernier_montant: rec.montant ?? null,
      updated_at: rec.date,
      fromDb: false,
    });
  };

  for (const cmd of commandes) {
    if (!cmd.client_tel) continue;
    upsertFallback({
      id: `cmd-${cmd.id}`,
      nom: cmd.client_nom,
      tel: cmd.client_tel,
      source:
        cmd.type_service === 'Chambre'
          ? 'hotel'
          : cmd.type_service === 'Livraison'
          ? 'livraison'
          : 'resto',
      bon: cmd.numero_bon,
      montant: cmd.montant_total,
      date: cmd.created_at,
    });
  }

  for (const s of sejours) {
    if (!s.client_tel) continue;
    upsertFallback({
      id: `sej-${s.id}`,
      nom: s.client_nom,
      tel: s.client_tel,
      source: 'hotel',
      bon: `CH-${s.chambre_numero}`,
      montant: s.montant_chambre,
      date: s.heure_arrivee,
    });
  }

  for (const r of reservations) {
    if (!r.client_tel) continue;
    upsertFallback({
      id: `res-${r.id}`,
      nom: r.client_nom,
      tel: r.client_tel,
      source: 'hotel',
      bon: 'RES',
      montant: r.acompte,
      date: r.created_at,
    });
  }

  for (const l of livraisons) {
    if (!l.client_tel) continue;
    upsertFallback({
      id: `liv-${l.id}`,
      nom: l.client_nom,
      tel: l.client_tel,
      source: 'livraison',
      bon: null,
      montant: l.montant_a_encaisser,
      date: l.created_at,
    });
  }

  for (const p of paiements) {
    if (!p.client_tel) continue;
    upsertFallback({
      id: `pay-${p.id}`,
      nom: p.client_nom,
      tel: p.client_tel,
      source: p.sejour_id ? 'hotel' : 'resto',
      bon: p.reference || null,
      montant: p.montant,
      date: p.created_at,
    });
  }

  return Array.from(byPhone.values()).sort(
    (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  );
}

export function getMenuDuJourItems(menus: MenuItem[]): MenuItem[] {
  const active = menus.filter((m) => m.actif && !m.est_epuise);
  const platsDuJour = active.filter((m) => m.est_plat_du_jour);
  return platsDuJour.length > 0 ? platsDuJour : active;
}

export function buildMenuDuJourWhatsAppText(
  etab: Etablissement,
  menus: MenuItem[],
  lang: AppLang = 'fr'
): string {
  const items = getMenuDuJourItems(menus);
  if (items.length === 0) {
    if (lang === 'en') {
      return `Menu of the Day - ${etab.nom}: Contact us to see today's available dishes!`;
    }
    if (lang === 'ar') {
      return `قائمة اليوم - ${etab.nom}: تواصل معنا لمعرفة أطباق اليوم المتوفرة!`;
    }
    return `Menu du Jour - ${etab.nom} : Contactez-nous pour découvrir nos plats disponibles !`;
  }

  const lines = items.map((m) => `• ${m.nom} - ${formatFCFA(m.prix)}`);
  if (lang === 'en') {
    return [
      `Menu of the Day - ${etab.nom} :`,
      ...lines,
      '',
      etab.telephone ? `Order on WhatsApp: ${etab.telephone}` : 'Order now!',
    ].join('\n');
  }
  if (lang === 'ar') {
    return [
      `قائمة اليوم - ${etab.nom} :`,
      ...lines,
      '',
      etab.telephone ? `للطلب عبر واتساب: ${etab.telephone}` : 'اطلب الآن!',
    ].join('\n');
  }
  return [
    `Menu du Jour - ${etab.nom} :`,
    ...lines,
    '',
    etab.telephone ? `Commandez au ${etab.telephone}` : 'Passez votre commande dès maintenant !',
  ].join('\n');
}

export function buildReceiptWhatsAppText(params: {
  etab: Etablissement;
  clientNom?: string;
  numeroBon: string;
  montant: number;
  kind: 'BON' | 'TICKET';
  lang?: AppLang;
}): string {
  const {etab, clientNom, numeroBon, montant, kind, lang = 'fr'} = params;
  const cleanClient = (clientNom || '').trim();
  const formattedTotal = formatFCFA(montant);

  if (lang === 'en') {
    const greeting = cleanClient ? `Hello ${cleanClient},` : 'Hello,';
    const docLabel = kind === 'BON' ? 'order ticket' : 'receipt';
    return `${greeting} thank you, here is your ${docLabel} (${numeroBon} - ${formattedTotal}) from ${etab.nom}. Please find the PDF attached.`;
  }
  if (lang === 'ar') {
    const greeting = cleanClient ? `مرحباً ${cleanClient}،` : 'مرحباً،';
    return `${greeting} شكراً لكم، إليكم الوصل رقم ${numeroBon} (${formattedTotal}) من ${etab.nom}. يرجى إرفاق ملف PDF.`;
  }
  const greeting = cleanClient ? `Bonjour ${cleanClient},` : 'Bonjour,';
  const docLabel = kind === 'BON' ? 'reçu / bon' : 'reçu';
  return `${greeting} merci, voici votre ${docLabel} N° ${numeroBon} (${formattedTotal}) chez ${etab.nom}. Veuillez trouver le PDF ci-joint.`;
}

export function buildHotelInvoiceWhatsAppText(params: {
  etab: Etablissement;
  clientNom?: string;
  chambreNumero: string;
  typeSejour: string;
  duree: number;
  montantChambre: number;
  supplement?: number;
  restoTotal?: number;
  acompte?: number;
  netTotal: number;
  lang?: AppLang;
}): string {
  const {
    etab,
    clientNom,
    chambreNumero,
    typeSejour,
    duree,
    montantChambre,
    supplement = 0,
    restoTotal = 0,
    acompte = 0,
    netTotal,
    lang = 'fr',
  } = params;
  const cleanClient = (clientNom || '').trim();
  if (lang === 'en') {
    const parts = [
      `${cleanClient ? `Hello ${cleanClient},` : 'Hello,'} thank you for staying at ${etab.nom}!`,
      `Room ${chambreNumero} (${typeSejour} × ${duree}): ${formatFCFA(montantChambre)}`,
      ...(supplement > 0 ? [`Overtime: +${formatFCFA(supplement)}`] : []),
      ...(restoTotal > 0 ? [`Restaurant/Bar: +${formatFCFA(restoTotal)}`] : []),
      ...(acompte > 0 ? [`Deposit paid: -${formatFCFA(acompte)}`] : []),
      `Total: ${formatFCFA(netTotal)}`,
    ];
    return parts.join('\n');
  }
  if (lang === 'ar') {
    const parts = [
      `${cleanClient ? `مرحباً ${cleanClient}،` : 'مرحباً،'} شكراً لإقامتكم في ${etab.nom}!`,
      `غرفة ${chambreNumero} (${typeSejour} × ${duree}): ${formatFCFA(montantChambre)}`,
      ...(supplement > 0 ? [`تمديد إضافي: +${formatFCFA(supplement)}`] : []),
      ...(restoTotal > 0 ? [`المطعم والبار: +${formatFCFA(restoTotal)}`] : []),
      ...(acompte > 0 ? [`الدفعة المقدمة: -${formatFCFA(acompte)}`] : []),
      `الإجمالي: ${formatFCFA(netTotal)}`,
    ];
    return parts.join('\n');
  }
  const parts = [
    `${cleanClient ? `Bonjour ${cleanClient},` : 'Bonjour,'} merci, voici votre reçu hôtel chez ${etab.nom} :`,
    `• Chambre ${chambreNumero} (${typeSejour} × ${duree}) : ${formatFCFA(montantChambre)}`,
    ...(supplement > 0 ? [`• Prolongation : +${formatFCFA(supplement)}`] : []),
    ...(restoTotal > 0 ? [`• Resto / Bar sur chambre : +${formatFCFA(restoTotal)}`] : []),
    ...(acompte > 0 ? [`• Acompte versé : -${formatFCFA(acompte)}`] : []),
    `Total : ${formatFCFA(netTotal)}`,
  ];
  return parts.join('\n');
}

export function buildCheckInWhatsAppText(params: {
  etab: Etablissement;
  clientNom: string;
  chambreNumero: string;
  typeSejour: string;
  duree: number;
  heureArrivee: string;
  heureDepartPrevue: string;
  montantChambre: number;
  acompteVerse: number;
  tarifHeure: number;
  lang?: AppLang;
}): string {
  const {
    etab,
    clientNom,
    chambreNumero,
    typeSejour,
    duree,
    heureArrivee,
    heureDepartPrevue,
    montantChambre,
    acompteVerse,
    tarifHeure,
    lang = 'fr',
  } = params;
  const reste = Math.max(0, montantChambre - (acompteVerse || 0));
  const entreeStr = formatDateTime(heureArrivee);
  const limiteStr = formatDateTime(heureDepartPrevue);

  if (lang === 'en') {
    return [
      `CHECK-IN TICKET - ${etab.nom}`,
      `Guest: ${clientNom}`,
      `Room: ${chambreNumero} (${typeSejour} × ${duree})`,
      `Check-in: ${entreeStr}`,
      `Check-out limit: ${limiteStr}`,
      `Total price: ${formatFCFA(montantChambre)}`,
      `Deposit / Paid: ${formatFCFA(acompteVerse)}`,
      `Balance due: ${formatFCFA(reste)}`,
      `Rule: Overtime = billed per hour (${formatFCFA(tarifHeure)}/h)`,
    ].join('\n');
  }

  if (lang === 'ar') {
    return [
      `وصل تسجيل الدخول - ${etab.nom}`,
      `النزيل: ${clientNom}`,
      `الغرفة: ${chambreNumero} (${typeSejour} × ${duree})`,
      `الدخول: ${entreeStr}`,
      `الحد الأقصى للمغادرة: ${limiteStr}`,
      `السعر الإجمالي: ${formatFCFA(montantChambre)}`,
      `الدفعة المقدمة: ${formatFCFA(acompteVerse)}`,
      `المتبقي للدفع: ${formatFCFA(reste)}`,
      `القاعدة: أي تجاوز يُحسب بالساعة (${formatFCFA(tarifHeure)}/ساعة)`,
    ].join('\n');
  }

  return [
    `BON DE CHECK-IN - ${etab.nom}`,
    `Client : ${clientNom}`,
    `Chambre : N° ${chambreNumero} (${typeSejour} × ${duree})`,
    `Entrée : ${entreeStr}`,
    `Limite libération : ${limiteStr}`,
    `Prix total : ${formatFCFA(montantChambre)}`,
    `Acompte / Payé : ${formatFCFA(acompteVerse)}`,
    `Reste à payer : ${formatFCFA(reste)}`,
    `Règle : Dépassement = facturé par heure (${formatFCFA(tarifHeure)}/h)`,
  ].join('\n');
}

function loadLocalLogo(): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = '/pwa-192x192.png';
  });
}

export async function downloadMenuDuJourImage(
  etab: Etablissement,
  menus: MenuItem[],
  lang: AppLang = 'fr'
): Promise<boolean> {
  const items = getMenuDuJourItems(menus).slice(0, 14);
  const width = 800;
  const rowHeight = 62;
  const headerHeight = 200;
  const footerHeight = 96;
  const listHeight = Math.max(120, items.length * rowHeight);
  const height = headerHeight + listHeight + footerHeight + 48;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  // Background
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, width, height);

  // Header Banner
  ctx.fillStyle = '#0E8A55';
  ctx.fillRect(0, 0, width, headerHeight);

  // Logo circle if available (same-origin)
  const logo = await loadLocalLogo();
  if (logo) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(82, 96, 44, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.clip();
    ctx.drawImage(logo, 42, 56, 80, 80);
    ctx.restore();
  }

  const textStartX = logo ? 148 : 48;
  ctx.fillStyle = '#D1FAE5';
  ctx.font = 'bold 20px "Plus Jakarta Sans", system-ui, sans-serif';
  const titleBadge =
    lang === 'en' ? 'MENU OF THE DAY' : lang === 'ar' ? 'قائمة اليوم' : 'MENU DU JOUR';
  ctx.fillText(titleBadge, textStartX, 68);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 36px "Outfit", system-ui, sans-serif';
  ctx.fillText(etab.nom.slice(0, 30), textStartX, 114);

  const dateLocale = lang === 'en' ? 'en-GB' : lang === 'ar' ? 'ar-EG' : 'fr-FR';
  const dateStr = new Date().toLocaleDateString(dateLocale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  ctx.fillStyle = '#ECFDF5';
  ctx.font = '500 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(`${dateStr}${etab.ville ? ` · ${etab.ville}` : ''}`, textStartX, 150);

  // Dishes Card
  let y = headerHeight + 28;
  if (items.length === 0) {
    ctx.fillStyle = '#57534E';
    ctx.font = '600 22px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(
      lang === 'en'
        ? 'Ask our team for today’s specials!'
        : 'Demandez nos plats disponibles du jour !',
      48,
      y + 54
    );
  } else {
    items.forEach((item, idx) => {
      const cardX = 36;
      const cardW = width - 72;
      const cardH = rowHeight - 10;

      ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F5F5F4';
      ctx.strokeStyle = '#E7E5E4';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(cardX, y, cardW, cardH, 14);
      ctx.fill();
      ctx.stroke();

      // Star indicator if flagged plat du jour
      const prefix = item.est_plat_du_jour ? '★ ' : '';
      ctx.fillStyle = '#161614';
      ctx.font = 'bold 21px "Plus Jakarta Sans", system-ui, sans-serif';
      const label = `${prefix}${item.nom}`.slice(0, 36);
      ctx.fillText(label, cardX + 20, y + 34);

      ctx.fillStyle = '#0E8A55';
      ctx.font = 'bold 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(formatFCFA(item.prix), cardX + cardW - 20, y + 34);
      ctx.textAlign = 'left';

      y += rowHeight;
    });
  }

  // Footer Bar
  const footerY = height - footerHeight;
  ctx.fillStyle = '#161614';
  ctx.fillRect(0, footerY, width, footerHeight);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 20px "Plus Jakarta Sans", system-ui, sans-serif';
  const cta =
    lang === 'en'
      ? `Order on WhatsApp${etab.telephone ? ` · ${etab.telephone}` : ''}`
      : lang === 'ar'
      ? `للطلب عبر واتساب${etab.telephone ? ` · ${etab.telephone}` : ''}`
      : `Commandez sur WhatsApp${etab.telephone ? ` · ${etab.telephone}` : ''}`;
  ctx.textAlign = 'center';
  ctx.fillText(cta, width / 2, footerY + 42);

  ctx.fillStyle = '#A8A29E';
  ctx.font = '500 15px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(etab.nom, width / 2, footerY + 70);
  ctx.textAlign = 'left';

  const slug = etab.nom.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28) || 'Menu';
  const link = document.createElement('a');
  link.download = `Menu_du_Jour_${slug}.png`;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}
