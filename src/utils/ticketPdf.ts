import {jsPDF} from 'jspdf';
import {
  formatDateTime,
  formatFCFA,
  formatPaymentMode,
  type Commande,
  type Etablissement,
  type Paiement,
} from '../types/efa';

function sanitizePdfText(str: string): string {
  return String(str || '')
    .replace(/[\u00A0\u202F\u2007]/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/—|–/g, '-');
}

function formatPdfFCFA(amount: number): string {
  const n = Math.round(amount || 0);
  const absFormatted = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '-' : ''}${absFormatted} F`;
}

export interface TicketPdfParams {
  kind: 'BON' | 'TICKET';
  etab: Etablissement;
  commande: Commande;
  caissierNom: string;
  modePaiement?: string;
  clientNom?: string;
  /** Date originale du ticket lors d'un re-téléchargement depuis l'historique. */
  dateIso?: string;
}

export function printTicketElementOnly(
  pdfFallback?: TicketPdfParams | (() => void),
  onFallbackPdf?: () => void
) {
  const areas = document.querySelectorAll('.printable-ticket-area');
  const targetArea = areas.length > 0 ? areas[areas.length - 1] : null;

  let printRoot = document.getElementById('efa-print-root');
  if (!printRoot) {
    printRoot = document.createElement('div');
    printRoot.id = 'efa-print-root';
    document.body.appendChild(printRoot);
  }

  printRoot.replaceChildren();
  if (targetArea) {
    const clone = targetArea.cloneNode(true) as HTMLElement;
    clone.style.border = 'none';
    clone.style.background = '#ffffff';
    clone.style.padding = '0';
    clone.style.margin = '0';
    printRoot.appendChild(clone);
  }

  document.body.classList.add('printing-ticket');

  let cleaned = false;
  let printOpened = false;
  let fallbackTimer: number | undefined;
  let detectTimer: number | undefined;

  const onBeforePrint = () => {
    printOpened = true;
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.body.classList.remove('printing-ticket');
    if (printRoot) printRoot.replaceChildren();
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', cleanup);
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    if (detectTimer !== undefined) window.clearTimeout(detectTimer);
  };

  const triggerPdfFallback = () => {
    cleanup();
    if (typeof pdfFallback === 'function') {
      pdfFallback();
      onFallbackPdf?.();
    } else if (pdfFallback) {
      downloadTicketPdf(pdfFallback);
      onFallbackPdf?.();
    }
  };

  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', cleanup);
  // Garde suffisamment longtemps pour laisser l'utilisateur manipuler l'aperçu Imprimer / Enregistrer en PDF
  fallbackTimer = window.setTimeout(cleanup, 12000);

  try {
    window.focus();
  } catch {
    // Ignorer si le navigateur restreint focus()
  }

  try {
    if (typeof window.print !== 'function') {
      triggerPdfFallback();
      return;
    }
    window.print();
  } catch {
    triggerPdfFallback();
    return;
  }

  // Si window.print() est bloqué silencieusement (mobile / WebView WhatsApp) et n'ouvre rien après 1s -> télécharge le PDF 72mm
  if (pdfFallback) {
    detectTimer = window.setTimeout(() => {
      if (!printOpened) {
        triggerPdfFallback();
      }
    }, 1000);
  }
}

export function downloadTicketPdf(params: TicketPdfParams) {
  const {kind, etab, commande, caissierNom, modePaiement, clientNom} = params;
  const items = commande.items || [];

  // Pré-calcul de la hauteur exacte pour format compact 72mm (marges généreuses à droite pour éviter toute coupure)
  const pageWidth = 72;
  const left = 4;
  const right = 66;
  const usableWidth = right - left;
  const itemLabelWidth = 37;

  const probe = new jsPDF({orientation: 'portrait', unit: 'mm', format: [pageWidth, 200]});
  probe.setFont('courier', 'normal');
  probe.setFontSize(7.5);

  let extraWrapLines = 0;
  items.forEach((it) => {
    const wrapped = probe.splitTextToSize(sanitizePdfText(`${it.quantite}x ${it.nom}`), itemLabelWidth) as string[];
    if (wrapped.length > 1) extraWrapLines += wrapped.length - 1;
  });
  const noteLines = commande.note
    ? (probe.splitTextToSize(sanitizePdfText(`Note : ${commande.note}`), usableWidth) as string[])
    : [];

  const estimatedHeight = Math.max(
    115,
    78 + items.length * 4.5 + extraWrapLines * 3.5 + (commande.frais_livraison > 0 ? 5 : 0) + noteLines.length * 3.6 + 14
  );

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [pageWidth, estimatedHeight],
  });

  let y = 7;

  const centerText = (text: string, size: number, bold = false) => {
    doc.setFont('courier', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(sanitizePdfText(text), usableWidth) as string[];
    lines.forEach((line) => {
      doc.text(line, pageWidth / 2, y, {align: 'center'});
      y += size * 0.44;
    });
  };

  const dashedLine = () => {
    doc.setDrawColor(160);
    doc.setLineDashPattern([1, 1], 0);
    doc.line(left, y, right, y);
    y += 3.5;
  };

  centerText(etab.nom.toUpperCase(), 9.5, true);
  if (etab.ville || etab.telephone) {
    centerText(`${etab.ville || ''} ${etab.telephone ? `- ${etab.telephone}` : ''}`.trim(), 7);
  }
  y += 1;
  centerText(
    kind === 'BON'
      ? `BON DE COMMANDE N° ${commande.numero_bon}`
      : `TICKET CAISSE - ${commande.numero_bon}`,
    8,
    true
  );
  centerText(formatDateTime(params.dateIso || commande.paid_at || new Date().toISOString()), 7);
  y += 1;
  dashedLine();

  doc.setFont('courier', 'normal');
  doc.setFontSize(7.5);
  doc.text(sanitizePdfText(`Destination : ${commande.cible}`).slice(0, 38), left, y);
  y += 4;
  doc.text(sanitizePdfText(`Serveur : ${commande.serveur_nom}`).slice(0, 38), left, y);
  y += 4;
  doc.text(sanitizePdfText(`Caissier : ${caissierNom}`).slice(0, 38), left, y);
  y += 4;
  if (clientNom || commande.client_nom) {
    doc.text(sanitizePdfText(`Client : ${clientNom || commande.client_nom}`).slice(0, 38), left, y);
    y += 4;
  }

  dashedLine();

  items.forEach((it) => {
    const label = sanitizePdfText(`${it.quantite}x ${it.nom}`);
    const price = formatPdfFCFA(it.prix * it.quantite);
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    const wrapped = doc.splitTextToSize(label, itemLabelWidth) as string[];
    doc.text(wrapped[0] || '', left, y);
    doc.text(price, right, y, {align: 'right'});
    y += 4;
    for (let i = 1; i < wrapped.length; i++) {
      doc.text(wrapped[i], left + 2.5, y);
      y += 3.5;
    }
  });

  if (commande.frais_livraison > 0) {
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.text('Frais livraison', left, y);
    doc.text(formatPdfFCFA(commande.frais_livraison), right, y, {align: 'right'});
    y += 4;
  }

  dashedLine();

  doc.setFont('courier', 'bold');
  doc.setFontSize(8.5);
  doc.text(kind === 'BON' ? 'TOTAL A PAYER' : 'TOTAL PAYE', left, y);
  doc.text(formatPdfFCFA(commande.montant_total), right, y, {align: 'right'});
  y += 5;

  doc.setFont('courier', 'bold');
  doc.setFontSize(7.5);
  if (kind === 'BON') {
    doc.text('STATUT : EN ATTENTE DE PAIEMENT', left, y);
    y += 4.5;
  } else if (modePaiement) {
    doc.text(sanitizePdfText(`REGLEMENT : ${formatPaymentMode(modePaiement)}`), left, y);
    y += 4.5;
  }

  if (noteLines.length > 0) {
    doc.setFont('courier', 'normal');
    doc.setFontSize(7);
    noteLines.forEach((line) => {
      doc.text(line, left, y);
      y += 3.5;
    });
  }

  y += 2;
  centerText(
    kind === 'BON' ? 'A présenter en caisse pour règlement' : 'Merci de votre visite !',
    7
  );

  const prefix = kind === 'BON' ? 'Bon' : 'Ticket';
  const cleanBon = (commande.numero_bon || 'commande').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`${prefix}_${cleanBon}.pdf`);
}

export function downloadFiscalBonsPdf(params: {
  etab: Etablissement;
  periodLabel: string;
  paidBons: Array<{
    date: string;
    numero: string;
    service: string;
    mode: string;
    caissier: string;
    client: string;
    montant: number;
  }>;
  totalsByMode: Array<{label: string; total: number; count: number}>;
  grandTotal: number;
}) {
  const {etab, periodLabel, paidBons, totalsByMode, grandTotal} = params;
  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});

  let y = 16;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(sanitizePdfText(`${etab.nom} - JOURNAL DES BONS PAYES (IMPOTS)`), 14, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    sanitizePdfText(`Établissement : ${etab.code_etablissement} - ${etab.ville || 'Togo'} - Période : ${periodLabel}`),
    14,
    y
  );
  y += 5;
  doc.text(
    sanitizePdfText(`Édité le : ${formatDateTime(new Date().toISOString())} - Total bons payés : ${paidBons.length}`),
    14,
    y
  );
  y += 8;

  // Summary by payment mode
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Récapitulatif par mode de paiement :', 14, y);
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  totalsByMode.forEach((m) => {
    doc.text(
      sanitizePdfText(`• ${m.label} (${m.count} encaissement${m.count > 1 ? 's' : ''}) : ${formatPdfFCFA(m.total)}`),
      18,
      y
    );
    y += 4.5;
  });
  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`TOTAL GENERAL ENCAISSE : ${formatPdfFCFA(grandTotal)}`, 14, y);
  y += 8;

  // Table header
  doc.setFillColor(245, 245, 244);
  doc.rect(14, y - 4, 182, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Date / Heure', 15, y);
  doc.text('N° Bon / Réf', 45, y);
  doc.text('Service / Client', 82, y);
  doc.text('Mode', 128, y);
  doc.text('Caissier', 154, y);
  doc.text('Montant', 194, y, {align: 'right'});
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  paidBons.forEach((b) => {
    if (y > 278) {
      doc.addPage();
      y = 16;
    }
    doc.text(sanitizePdfText(b.date).slice(0, 16), 15, y);
    doc.text(sanitizePdfText(b.numero).slice(0, 18), 45, y);
    doc.text(sanitizePdfText(`${b.service}${b.client ? ` (${b.client})` : ''}`).slice(0, 26), 82, y);
    doc.text(sanitizePdfText(b.mode).slice(0, 14), 128, y);
    doc.text(sanitizePdfText(b.caissier).slice(0, 16), 154, y);
    doc.text(formatPdfFCFA(b.montant), 194, y, {align: 'right'});
    y += 5;
  });

  const cleanDate = new Date().toISOString().slice(0, 10);
  doc.save(`Compta_Bons_Payes_${etab.code_etablissement}_${cleanDate}.pdf`);
}

export function playSoftNotificationTone() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Ignore autoplay restriction
  }
}

export function normalizeComptaModeKey(rawMode?: string | null): 'especes' | 'flooz' | 'tmoney' | 'mixx' | 'carte' | 'autre' {
  const m = (rawMode || '').trim().toLowerCase();
  if (m === 'espèces' || m === 'especes') return 'especes';
  if (m === 'moov money' || m === 'flooz') return 'flooz';
  if (m === 't-money' || m === 'tmoney') return 'tmoney';
  if (m === 'mix by yas' || m === 'mixx by yas' || m === 'mixx') return 'mixx';
  if (m === 'carte bancaire' || m === 'carte') return 'carte';
  return 'autre';
}

export type ComptaScope = 'all' | 'hotel' | 'resto';

export function isHotelPaiement(p: Paiement, cmdById: Map<string, Commande>): boolean {
  if (p.type_paiement === 'sejour_checkout' || p.type_paiement === 'acompte_reservation') {
    return true;
  }
  if (p.sejour_id) return true;
  if (p.commande_id) {
    const cmd = cmdById.get(p.commande_id);
    if (cmd?.type_service === 'Chambre') return true;
  }
  return false;
}

export function downloadHotelInvoicePdf(params: {
  etab: Etablissement;
  chambreNumero: string;
  chambreType: string;
  clientNom: string;
  clientTel?: string | null;
  pieceType?: string | null;
  pieceNumero?: string | null;
  typeSejour: string;
  dureePrevue: number;
  montantChambre: number;
  supplementProlongation: number;
  overtimeHours?: number;
  tarifHeure?: number;
  extrasCommandes: Commande[];
  acompteVerse: number;
  netAPayer: number;
  modePaiement: string;
  receptionnisteNom: string;
}) {
  const {
    etab,
    chambreNumero,
    chambreType,
    clientNom,
    clientTel,
    pieceType,
    pieceNumero,
    typeSejour,
    dureePrevue,
    montantChambre,
    supplementProlongation,
    overtimeHours = 0,
    tarifHeure = 0,
    extrasCommandes,
    acompteVerse,
    netAPayer,
    modePaiement,
    receptionnisteNom,
  } = params;

  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});
  let y = 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(sanitizePdfText(`${etab.nom.toUpperCase()} - FACTURE HOTEL`), 14, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    sanitizePdfText(
      `Établissement : ${etab.code_etablissement}${etab.ville ? ` - ${etab.ville}` : ''}${etab.telephone ? ` - Tél : ${etab.telephone}` : ''}`
    ),
    14,
    y
  );
  y += 5;
  doc.text(sanitizePdfText(`Date d'édition : ${formatDateTime(new Date().toISOString())}`), 14, y);
  y += 8;

  doc.setDrawColor(210);
  doc.line(14, y, 196, y);
  y += 7;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(sanitizePdfText(`Chambre ${chambreNumero} (${chambreType})`), 14, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(sanitizePdfText(`Client : ${clientNom}`), 14, y);
  if (clientTel) {
    doc.text(sanitizePdfText(`WhatsApp : ${clientTel}`), 120, y);
  }
  y += 5;
  if (pieceType || pieceNumero) {
    doc.text(
      sanitizePdfText(`Pièce d'identité : ${pieceType || 'Pièce'} ${pieceNumero || ''}`.trim()),
      14,
      y
    );
    y += 5;
  }
  doc.text(sanitizePdfText(`Réception / Caisse Hôtel : ${receptionnisteNom}`), 14, y);
  y += 8;

  // Table header
  doc.setFillColor(245, 245, 244);
  doc.rect(14, y - 4, 182, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Désignation', 16, y);
  doc.text('Détail', 110, y);
  doc.text('Montant', 194, y, {align: 'right'});
  y += 7;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(sanitizePdfText(`Séjour Chambre ${chambreNumero}`), 16, y);
  doc.text(sanitizePdfText(`${typeSejour} x ${dureePrevue}`), 110, y);
  doc.text(formatPdfFCFA(montantChambre), 194, y, {align: 'right'});
  y += 6;

  if (supplementProlongation > 0) {
    const otDetail =
      overtimeHours > 0 && tarifHeure > 0
        ? `${overtimeHours} heure${overtimeHours > 1 ? 's' : ''} x ${formatPdfFCFA(tarifHeure)}/h`
        : 'Dépassement horaire';
    doc.text(sanitizePdfText(`Dépassement (${overtimeHours || 1}h)`), 16, y);
    doc.text(sanitizePdfText(otDetail), 110, y);
    doc.text(`+${formatPdfFCFA(supplementProlongation)}`, 194, y, {align: 'right'});
    y += 6;
  }

  let extrasTotal = 0;
  for (const cmd of extrasCommandes) {
    if (y > 265) {
      doc.addPage();
      y = 18;
    }
    extrasTotal += cmd.montant_total || 0;
    const itemsLabel = (cmd.items || []).map((i) => `${i.quantite}x ${i.nom}`).join(', ');
    doc.text(sanitizePdfText(`Extra ${cmd.numero_bon}`), 16, y);
    doc.text(sanitizePdfText(itemsLabel).slice(0, 42), 110, y);
    doc.text(`+${formatPdfFCFA(cmd.montant_total)}`, 194, y, {align: 'right'});
    y += 5.5;
  }

  y += 2;
  doc.line(14, y, 196, y);
  y += 7;

  const totalBrut = montantChambre + supplementProlongation + extrasTotal;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text('Total Brut (Chambre + Prolongation + Extras)', 16, y);
  doc.text(formatPdfFCFA(totalBrut), 194, y, {align: 'right'});
  y += 5.5;

  if (acompteVerse > 0) {
    doc.text('Acompte / Montant déjà payé', 16, y);
    doc.text(`-${formatPdfFCFA(acompteVerse)}`, 194, y, {align: 'right'});
    y += 5.5;
  }

  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('NET PAYÉ AU CHECK-OUT', 16, y);
  doc.text(formatPdfFCFA(netAPayer), 194, y, {align: 'right'});
  y += 7;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(sanitizePdfText(`Mode de règlement : ${formatPaymentMode(modePaiement)}`), 16, y);
  y += 12;

  doc.setFontSize(8.5);
  doc.text(sanitizePdfText(`Merci de votre séjour chez ${etab.nom} !`), 105, y, {align: 'center'});

  const cleanRoom = chambreNumero.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanDate = new Date().toISOString().slice(0, 10);
  doc.save(`Facture_Chambre_${cleanRoom}_${cleanDate}.pdf`);
}

export function downloadCheckInTicketPdf(params: {
  etab: Etablissement;
  chambreNumero: string;
  chambreType: string;
  clientNom: string;
  clientTel?: string | null;
  pieceType?: string | null;
  pieceNumero?: string | null;
  typeSejour: string;
  dureePrevue: number;
  heureArrivee: string;
  heureDepartPrevue: string;
  montantChambre: number;
  acompteVerse: number;
  tarifHeure: number;
  receptionnisteNom: string;
}) {
  const {
    etab,
    chambreNumero,
    chambreType,
    clientNom,
    clientTel,
    pieceType,
    pieceNumero,
    typeSejour,
    dureePrevue,
    heureArrivee,
    heureDepartPrevue,
    montantChambre,
    acompteVerse,
    tarifHeure,
    receptionnisteNom,
  } = params;

  const resteAPayer = Math.max(0, montantChambre - (acompteVerse || 0));
  const pageWidth = 72;
  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: [pageWidth, 160]});
  let y = 7;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(sanitizePdfText(etab.nom.toUpperCase()), pageWidth / 2, y, {align: 'center'});
  y += 4;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  const sub = [etab.ville, etab.telephone].filter(Boolean).join(' · ');
  if (sub) {
    doc.text(sanitizePdfText(sub), pageWidth / 2, y, {align: 'center'});
    y += 3.5;
  }
  doc.text(sanitizePdfText(`Réception : ${receptionnisteNom}`), pageWidth / 2, y, {align: 'center'});
  y += 4;

  doc.line(4, y, pageWidth - 4, y);
  y += 4.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('BON DE CHECK-IN', pageWidth / 2, y, {align: 'center'});
  y += 4.5;
  doc.setFontSize(9.5);
  doc.text(sanitizePdfText(`Chambre N° ${chambreNumero} (${chambreType})`), pageWidth / 2, y, {align: 'center'});
  y += 5;

  doc.line(4, y, pageWidth - 4, y);
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  const clientLines = doc.splitTextToSize(sanitizePdfText(`Client : ${clientNom}`), pageWidth - 8);
  doc.text(clientLines, 4, y);
  y += clientLines.length * 3.8;

  if (clientTel) {
    doc.text(sanitizePdfText(`WhatsApp : ${clientTel}`), 4, y);
    y += 3.8;
  }
  if (pieceType || pieceNumero) {
    doc.text(sanitizePdfText(`Pièce : ${pieceType || ''} ${pieceNumero || ''}`.trim()), 4, y);
    y += 3.8;
  }
  doc.text(sanitizePdfText(`Séjour : ${typeSejour} x ${dureePrevue}`), 4, y);
  y += 4.2;

  doc.setFont('helvetica', 'bold');
  doc.text(sanitizePdfText(`Entrée : ${formatDateTime(heureArrivee)}`), 4, y);
  y += 4;
  doc.text(sanitizePdfText(`Limite libération : ${formatDateTime(heureDepartPrevue)}`), 4, y);
  y += 5;

  doc.line(4, y, pageWidth - 4, y);
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.text('Prix total :', 4, y);
  doc.text(formatPdfFCFA(montantChambre), pageWidth - 4, y, {align: 'right'});
  y += 4.2;

  doc.text('Acompte payé :', 4, y);
  doc.text(formatPdfFCFA(acompteVerse), pageWidth - 4, y, {align: 'right'});
  y += 4.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('RESTE À PAYER :', 4, y);
  doc.text(formatPdfFCFA(resteAPayer), pageWidth - 4, y, {align: 'right'});
  y += 5.5;

  doc.line(4, y, pageWidth - 4, y);
  y += 4.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  const ruleLines = doc.splitTextToSize(
    sanitizePdfText(`Règle : Dépassement = facturé par heure (${formatPdfFCFA(tarifHeure)}/heure)`),
    pageWidth - 8
  );
  doc.text(ruleLines, pageWidth / 2, y, {align: 'center'});
  y += ruleLines.length * 3.8 + 3;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(sanitizePdfText(`Merci de votre séjour chez ${etab.nom}`), pageWidth / 2, y, {align: 'center'});

  const cleanRoom = chambreNumero.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanDate = new Date().toISOString().slice(0, 10);
  doc.save(`Bon_CheckIn_Ch${cleanRoom}_${cleanDate}.pdf`);
}

export function computeComptaSummary(
  paiements: Paiement[],
  commandes: Commande[],
  period: 'day' | 'week' | 'month' | 'all',
  scope: ComptaScope = 'all'
) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const cutoff7d = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const cutoff30d = now.getTime() - 30 * 24 * 60 * 60 * 1000;

  const cmdById = new Map(commandes.map((c) => [c.id, c]));

  const settled = paiements.filter((p) => {
    if (p.mode_paiement.toLowerCase() === 'credit' || p.est_regle === false) return false;
    if (scope === 'all') return true;
    const hotel = isHotelPaiement(p, cmdById);
    return scope === 'hotel' ? hotel : !hotel;
  });

  const totalJour = settled
    .filter((p) => new Date(p.created_at).getTime() >= startOfToday)
    .reduce((s, p) => s + (p.montant || 0), 0);
  const totalSemaine = settled
    .filter((p) => new Date(p.created_at).getTime() >= cutoff7d)
    .reduce((s, p) => s + (p.montant || 0), 0);
  const totalMois = settled
    .filter((p) => new Date(p.created_at).getTime() >= cutoff30d)
    .reduce((s, p) => s + (p.montant || 0), 0);

  const cutoff =
    period === 'day'
      ? startOfToday
      : period === 'week'
      ? cutoff7d
      : period === 'month'
      ? cutoff30d
      : 0;

  const inPeriod = settled.filter((p) => new Date(p.created_at).getTime() >= cutoff);

  const buckets: Record<'especes' | 'flooz' | 'tmoney' | 'mixx' | 'carte', {label: string; total: number; count: number}> = {
    especes: {label: 'Espèces', total: 0, count: 0},
    flooz: {label: 'Flooz (Moov)', total: 0, count: 0},
    tmoney: {label: 'T-Money', total: 0, count: 0},
    mixx: {label: 'Mixx (Yas)', total: 0, count: 0},
    carte: {label: 'Carte', total: 0, count: 0},
  };

  let otherTotal = 0;
  let otherCount = 0;

  for (const p of inPeriod) {
    const k = normalizeComptaModeKey(p.mode_paiement);
    if (k === 'autre') {
      otherTotal += p.montant || 0;
      otherCount += 1;
    } else {
      buckets[k].total += p.montant || 0;
      buckets[k].count += 1;
    }
  }

  const modeList = [
    buckets.especes,
    buckets.flooz,
    buckets.tmoney,
    buckets.mixx,
    buckets.carte,
    ...(otherCount > 0 ? [{label: 'Wave / Orange / Autre', total: otherTotal, count: otherCount}] : []),
  ];

  const paidBons = inPeriod.map((p) => {
    const cmd = p.commande_id ? cmdById.get(p.commande_id) : undefined;
    return {
      id: p.id,
      date: formatDateTime(p.created_at),
      rawDate: p.created_at,
      numero: cmd?.numero_bon || p.reference || p.id.slice(0, 8).toUpperCase(),
      service:
        cmd?.cible ||
        (p.type_paiement === 'sejour_checkout'
          ? 'Séjour Hôtel'
          : p.type_paiement === 'acompte_reservation'
          ? 'Acompte Réservation Hôtel'
          : p.type_paiement.replace('_', ' ')),
      mode: formatPaymentMode(p.mode_paiement),
      caissier: p.caissier_nom,
      client: p.client_nom || cmd?.client_nom || '',
      montant: p.montant || 0,
    };
  });

  const periodTotal = inPeriod.reduce((s, p) => s + (p.montant || 0), 0);

  return {
    totalJour,
    totalSemaine,
    totalMois,
    periodTotal,
    modeList,
    paidBons,
  };
}
