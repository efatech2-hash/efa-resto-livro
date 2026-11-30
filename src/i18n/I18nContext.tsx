import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {ROLE_LABELS, ROLE_LABELS_FEMME, type RoleType, type SexeType} from '../types/efa';

export type AppLang = 'fr' | 'en' | 'ar';

const LANG_STORAGE_KEY = 'efa_lang_v1';

const TRANSLATIONS = {
  fr: {
    // Common & Navigation
    appName: 'EFA RESTO-LIVRO',
    refresh: 'Actualiser',
    refreshing: 'Actualisation...',
    signOut: 'Déconnexion',
    signOutShort: 'Se déconnecter',
    close: 'Fermer',
    cancel: 'Annuler',
    confirm: 'Confirmer',
    save: 'Enregistrer',
    delete: 'Supprimer',
    yes: 'Oui',
    no: 'Non',
    search: 'Rechercher',
    back: 'Retour',
    done: 'Terminer',
    language: 'Langue',
    langName: 'Français',
    switchPin: 'Changer (PIN)',
    configTeamBtn: 'CONFIGURATION / MON ÉQUIPE',
    configTeamShort: 'ÉQUIPE',
    readOnlyMode: 'MODE LECTURE SEULE',
    regularizeNow: 'Régulariser maintenant',
    navServeur: 'Serveur',
    navCaisse: 'Caisse',
    navCuisineBar: 'Cuisine / Bar',
    navBar: 'Bar',
    navLivraisons: 'Livraisons',
    navMesLivraisons: 'Mes Livraisons',
    navHotel: 'Hôtel',
    navTableReservations: 'Réservations Tables',
    navMesTaches: 'Mes Tâches',
    navConfigEquipe: 'Config / Équipe',
    navStockMenu: 'Stock et Menu',
    navBilanCompta: 'Bilan & Compta',
    trialUntil: 'Essai gratuit jusqu’au',
    planActive: 'Formules {formule} active',

    // Auth Screen
    saasPlans: 'Formules SaaS',
    trial7Days: 'Essai 7 jours',
    empPinNav: 'Connexion Employé (PIN)',
    startTrial: 'Démarrer l’essai',
    tabPatron: 'Patron',
    tabEmployes: 'Employés',
    tabCreateEtab: 'Créer Etab.',
    patronLoginTitle: 'Connexion Patron',
    patronLoginSub: 'Réservé au propriétaire de l’établissement (e-mail et mot de passe).',
    emailLabel: 'Adresse e-mail',
    passwordLabel: 'Mot de passe',
    connecting: 'Connexion...',
    loginPatronBtn: 'Se connecter (Patron)',
    createEtabTitle: 'Créer un établissement',
    createEtabSub: '7 jours d’essai gratuit immédiat sans carte bancaire.',
    emailPatronLabel: 'E-mail Patron',
    etabNameLabel: 'Nom de l’établissement',
    patronNameLabel: 'Nom complet du Patron',
    phoneLabel: 'Téléphone',
    cityLabel: 'Ville',
    planLabel: 'Formules choisies',
    languagePrefLabel: 'Langue de l’application',
    genderLabel: 'Sexe',
    maleLabel: 'Homme',
    femaleLabel: 'Femme',
    creatingEtab: 'Création en cours...',
    createAndActivateBtn: 'Créer et activer 7 jours gratuits',
    empLoginTitle: 'Connexion Employé',
    empLoginSub:
      'Sans e-mail : entrez le code établissement et votre code PIN à 4 chiffres (ou sélectionnez votre nom).',
    showListBtn: 'Afficher',
    directPinTitle: 'Connexion directe par Code Établissement + PIN',
    pinLabel: 'Code PIN (4 chiffres)',
    clearPin: 'Effacer',
    verifying: 'Vérification...',
    enterBtn: 'Entrée',
    heroBadge: 'Plateforme Multi-Établissements · Bar · Restaurant · Livraison · Hôtel',
    heroTitle: 'Pilotez votre caisse, cuisine, stock, livraisons et chambres depuis un seul outil.',
    heroDesc:
      'Encaissement Espèces, Carte Bancaire et Mobile Money (Mix by Yas, Moov Money, Orange Money, Wave), déduction automatique des recettes en stock et mode hors-ligne sur téléphone, tablette et ordinateur.',
    payBtn: 'Payer',

    // ServeurView
    orderTakingTitle: 'Prise de Commande',
    orderStatusTitle: 'État de mes commandes',
    history24Title: 'Historique (24h)',
    tabOrder: 'Commander',
    tabOrderStatus: 'État commandes',
    tabHistory: 'Historique',
    filterAll: 'Tout',
    filterMenuDuJour: 'Plat du Jour',
    filterDrinks: 'Boissons',
    filterDishes: 'Plats',
    filterGrills: 'Grillades',
    sendToCashier: 'Envoyer à la Caisse',
    sending: 'Envoi...',
    clearCart: 'Vider',
    cartTitle: 'Panier en cours',
    serviceType: 'Type de service',
    tableLabel: 'Table',
    terraceLabel: 'Terrasse',
    takeawayLabel: 'À Emporter',
    roomLabel: 'Chambre',
    notePlaceholder: 'Note cuisine / bar (ex: peu pimenté, bien frais)...',
    whatsappMenuDuJour: 'Menu du Jour WhatsApp',
    downloadMenuImg: 'Télécharger Image Menu',
    menuImgDownloaded: 'Image du Menu du Jour téléchargée pour WhatsApp.',
    clientNameOptLabel: 'Nom Client (optionnel)',
    clientWaNumberOptLabel: 'Numéro WhatsApp Client (optionnel)',
    sendWhatsAppBtn: 'WhatsApp',
    clientLabel: 'Client',
    waCollectedLabel: 'WhatsApp collecté',
    waAutoSendHint: 'Numéro collecté : télécharge le PDF et ouvre WhatsApp directement.',
    typeHotelLabel: 'Hôtel',
    typeRestoLabel: 'Resto',

    // CaissierView
    caisseTitle: 'Caisse & Encaissements',
    todayReceipts: 'Recette du jour',
    tabToProcess: 'À traiter',
    tabHistory24h: 'Historique 24h',
    tabCompta: 'Compta',
    tabCredit: 'Crédit',
    noPendingOrders: 'Aucune commande en attente',
    totalToCollect: 'Total à encaisser',
    validateAndBon: 'VALIDER & BON',
    viewBon: 'Voir Bon',
    collectBtn: 'ENCAISSER',
    bonPendingStatus: 'Bon en attente de paiement',
    bonKeepPendingNote: 'Après impression ou PDF, ce bon reste En attente jusqu’à l’encaissement.',
    printBtn: 'Imprimer',
    downloadPdfBtn: 'Télécharger PDF',
    sendWhatsAppClientBtn: 'Envoyer sur WhatsApp Client',
    whatsappClientTitle: 'Envoyer le bon / reçu sur WhatsApp',
    whatsappClientNumberLabel: 'Numéro WhatsApp du client',
    whatsappClientNameLabel: 'Nom du client (optionnel)',
    whatsappSendAndSaveBtn: 'Télécharger PDF & Ouvrir WhatsApp',
    whatsappSavedNote: 'Client enregistré dans Clients WhatsApp et PDF téléchargé pour envoi.',
    printFallbackPdfNote:
      'Impression bloquée sur cet appareil : le PDF (72mm) a été téléchargé automatiquement pour WhatsApp.',
    ticketSavedTitle: 'Ticket de caisse enregistré',
    totalDay: 'Total vendu · Jour',
    totalWeek: 'Total vendu · Semaine (7j)',
    totalMonth: 'Total vendu · Mois (30j)',
    downloadTaxPdf: 'Télécharger PDF Impôts',

    // CuisineBarView
    kitchenBarTitle: 'Écran Cuisine & Bar',
    viewAll: 'Tout voir',
    kitchenZone: 'Cuisine (Plats/Grill)',
    barZone: 'Bar (Boissons)',
    startPrep: 'EN PRÉPARATION',
    markReady: 'MARQUER PRÊT',
    markServed: 'REMETTRE / SERVI',
    noKitchenOrders: 'Aucune commande à préparer',

    // LivraisonView
    deliveriesTitle: 'Livraisons & Suivi Livreurs',
    myDeliveriesTitle: 'Mes Livraisons',
    filterAllDel: 'Toutes',
    filterToDeliver: 'À livrer',
    filterInProgress: 'En cours',
    filterDelivered: 'Livrées',
    newDeliveryBtn: 'Nouvelle livraison',
    startDeliveryBtn: 'Démarrer livraison',
    markDeliveredBtn: 'Marquer comme LIVRÉ',

    // MenuStockView
    stockMenuTitle: 'Stock et Menu',
    tabMenu: 'Menu',
    tabStock: 'Stock',
    tabClientsWa: 'Clients WhatsApp',
    tabSubscriptions: 'Formules & Abonnement',
    addToMenuBtn: 'Ajouter au Menu',
    newIngredientBtn: 'Nouvel ingrédient / boisson',
    restockBtn: 'Approvisionner',
    menuDuJourShareBoxTitle: 'Diffuser le Menu du Jour sur WhatsApp',
    menuDuJourShareBoxDesc:
      'Envoyez la liste du jour avec les prix en un clic ou téléchargez l’affiche image pour vos statuts et listes de diffusion.',
    waClientsTitle: 'Clients WhatsApp enregistrés',
    waClientsDesc:
      'Numéros collectés depuis les bons, tickets de caisse et livraisons. Relancez vos clients directement sur WhatsApp.',
    waRelanceBtn: 'Relancer WhatsApp',
    waAddClientBtn: 'Ajouter un client',
    waExportCsvBtn: 'Exporter CSV',
    waNoClients: 'Aucun client WhatsApp enregistré pour le moment.',

    // EquipeConfigView
    teamConfigTitle: 'Configuration / Mon Équipe',
    etabCodeLabel: 'Code établissement',
    copyBtn: 'Copier',
    copiedBtn: 'Copié',
    createEmployeeBtn: 'Créer un employé',

    // StatistiquesView
    statsTitle: 'Bilan, Comptabilité & Historique',
    periodDay: 'Jour',
    periodWeek: 'Semaine (7j)',
    periodMonth: 'Mois (30j)',
    periodAll: 'Tout l’historique',
    comptaSectionTitle: 'Compta · Bilan Caisse & Déclaration Impôts',
    exportTaxPdfBtn: 'Exporter PDF Impôts',

    // HotelView
    hotelTitle: 'Module Hôtel · Réception, Chambres & Ménage',
    cleaningTasksTitle: 'Mes Tâches de Ménage',
    tabRooms: 'Chambres',
    tabReservations: 'Réservations',
    tabCleaning: 'Ménage',
    tabToClean: 'À nettoyer',
  },

  en: {
    appName: 'EFA RESTO-LIVRO',
    refresh: 'Refresh',
    refreshing: 'Refreshing...',
    signOut: 'Sign Out',
    signOutShort: 'Log out',
    close: 'Close',
    cancel: 'Cancel',
    confirm: 'Confirm',
    save: 'Save',
    delete: 'Delete',
    yes: 'Yes',
    no: 'No',
    search: 'Search',
    back: 'Back',
    done: 'Done',
    language: 'Language',
    langName: 'English',
    switchPin: 'Switch (PIN)',
    configTeamBtn: 'SETTINGS / MY TEAM',
    configTeamShort: 'TEAM',
    readOnlyMode: 'READ-ONLY MODE',
    regularizeNow: 'Renew Now',
    navServeur: 'Waiter',
    navCaisse: 'Cashier',
    navCuisineBar: 'Kitchen / Bar',
    navBar: 'Bar',
    navLivraisons: 'Deliveries',
    navMesLivraisons: 'My Deliveries',
    navHotel: 'Hotel',
    navTableReservations: 'Table Reservations',
    navMesTaches: 'My Tasks',
    navConfigEquipe: 'Settings / Team',
    navStockMenu: 'Stock & Menu',
    navBilanCompta: 'Reports & Accounting',
    trialUntil: 'Free trial until',
    planActive: '{formule} plan active',

    saasPlans: 'SaaS Plans',
    trial7Days: '7-day trial',
    empPinNav: 'Staff Login (PIN)',
    startTrial: 'Start free trial',
    tabPatron: 'Owner',
    tabEmployes: 'Staff',
    tabCreateEtab: 'Create Venue',
    patronLoginTitle: 'Owner Sign In',
    patronLoginSub: 'Reserved for establishment owners (email and password).',
    emailLabel: 'Email address',
    passwordLabel: 'Password',
    connecting: 'Signing in...',
    loginPatronBtn: 'Sign In (Owner)',
    createEtabTitle: 'Create an establishment',
    createEtabSub: '7-day instant free trial, no credit card required.',
    emailPatronLabel: 'Owner Email',
    etabNameLabel: 'Establishment Name',
    patronNameLabel: 'Owner Full Name',
    phoneLabel: 'Phone',
    cityLabel: 'City',
    planLabel: 'Selected Plan',
    languagePrefLabel: 'Application Language',
    genderLabel: 'Gender',
    maleLabel: 'Male',
    femaleLabel: 'Female',
    creatingEtab: 'Creating...',
    createAndActivateBtn: 'Create & activate 7 free days',
    empLoginTitle: 'Staff Login',
    empLoginSub:
      'No email needed: enter the establishment code and your 4-digit PIN (or tap your name).',
    showListBtn: 'Show',
    directPinTitle: 'Direct login with Establishment Code + PIN',
    pinLabel: '4-digit PIN',
    clearPin: 'Clear',
    verifying: 'Verifying...',
    enterBtn: 'Enter',
    heroBadge: 'Multi-Venue Platform · Bar · Restaurant · Delivery · Hotel',
    heroTitle: 'Manage your cashier, kitchen, inventory, deliveries and rooms in one app.',
    heroDesc:
      'Cash, Card & Mobile Money payments (Mixx by Yas, Moov Money, Orange Money, Wave), automatic stock deduction and offline mode on phone, tablet and desktop.',
    payBtn: 'Pay',

    orderTakingTitle: 'Take Order',
    orderStatusTitle: 'My Order Status',
    history24Title: 'History (24h)',
    tabOrder: 'Order',
    tabOrderStatus: 'Order Status',
    tabHistory: 'History',
    filterAll: 'All',
    filterMenuDuJour: 'Menu of the Day',
    filterDrinks: 'Drinks',
    filterDishes: 'Dishes',
    filterGrills: 'Grills',
    sendToCashier: 'Send to Cashier',
    sending: 'Sending...',
    clearCart: 'Clear',
    cartTitle: 'Current Order',
    serviceType: 'Service type',
    tableLabel: 'Table',
    terraceLabel: 'Terrace',
    takeawayLabel: 'Takeaway',
    roomLabel: 'Room',
    notePlaceholder: 'Kitchen / bar note (e.g. less spicy, cold)...',
    whatsappMenuDuJour: 'WhatsApp Menu of the Day',
    downloadMenuImg: 'Download Menu Image',
    menuImgDownloaded: 'Menu of the Day image downloaded for WhatsApp.',
    clientNameOptLabel: 'Client Name (optional)',
    clientWaNumberOptLabel: 'Client WhatsApp Number (optional)',
    sendWhatsAppBtn: 'WhatsApp',
    clientLabel: 'Client',
    waCollectedLabel: 'Collected WhatsApp',
    waAutoSendHint: 'Number collected: downloads PDF and opens WhatsApp directly.',
    typeHotelLabel: 'Hotel',
    typeRestoLabel: 'Restaurant',

    caisseTitle: 'Cashier & Payments',
    todayReceipts: "Today's sales",
    tabToProcess: 'To Process',
    tabHistory24h: '24h History',
    tabCompta: 'Accounting',
    tabCredit: 'Credit',
    noPendingOrders: 'No pending orders',
    totalToCollect: 'Total to collect',
    validateAndBon: 'VALIDATE & TICKET',
    viewBon: 'View Ticket',
    collectBtn: 'COLLECT',
    bonPendingStatus: 'Ticket pending payment',
    bonKeepPendingNote: 'After printing or PDF download, this ticket stays Pending until paid.',
    printBtn: 'Print',
    downloadPdfBtn: 'Download PDF',
    sendWhatsAppClientBtn: 'Send via Client WhatsApp',
    whatsappClientTitle: 'Send ticket / receipt on WhatsApp',
    whatsappClientNumberLabel: 'Client WhatsApp Number',
    whatsappClientNameLabel: 'Client Name (optional)',
    whatsappSendAndSaveBtn: 'Download PDF & Open WhatsApp',
    whatsappSavedNote: 'Client saved to WhatsApp Clients and PDF downloaded for sharing.',
    printFallbackPdfNote:
      'Printing blocked on this device: 72mm PDF downloaded automatically for WhatsApp.',
    ticketSavedTitle: 'Receipt saved',
    totalDay: 'Total sold · Today',
    totalWeek: 'Total sold · Week (7d)',
    totalMonth: 'Total sold · Month (30d)',
    downloadTaxPdf: 'Download Tax PDF',

    kitchenBarTitle: 'Kitchen & Bar Display',
    viewAll: 'View All',
    kitchenZone: 'Kitchen (Dishes/Grill)',
    barZone: 'Bar (Drinks)',
    startPrep: 'START PREPARING',
    markReady: 'MARK READY',
    markServed: 'MARK SERVED',
    noKitchenOrders: 'No orders to prepare',

    deliveriesTitle: 'Deliveries & Drivers',
    myDeliveriesTitle: 'My Deliveries',
    filterAllDel: 'All',
    filterToDeliver: 'To Deliver',
    filterInProgress: 'In Progress',
    filterDelivered: 'Delivered',
    newDeliveryBtn: 'New Delivery',
    startDeliveryBtn: 'Start Delivery',
    markDeliveredBtn: 'Mark as DELIVERED',

    stockMenuTitle: 'Stock & Menu',
    tabMenu: 'Menu',
    tabStock: 'Stock',
    tabClientsWa: 'WhatsApp Clients',
    tabSubscriptions: 'Plans & Subscription',
    addToMenuBtn: 'Add to Menu',
    newIngredientBtn: 'New ingredient / drink',
    restockBtn: 'Restock',
    menuDuJourShareBoxTitle: 'Broadcast Menu of the Day on WhatsApp',
    menuDuJourShareBoxDesc:
      'Send today’s dishes and prices in one tap or download an image card for WhatsApp statuses and broadcast lists.',
    waClientsTitle: 'Saved WhatsApp Clients',
    waClientsDesc:
      'Numbers collected from tickets, receipts and deliveries. Message clients again directly on WhatsApp.',
    waRelanceBtn: 'Message on WhatsApp',
    waAddClientBtn: 'Add client',
    waExportCsvBtn: 'Export CSV',
    waNoClients: 'No WhatsApp clients saved yet.',

    teamConfigTitle: 'Settings / My Team',
    etabCodeLabel: 'Establishment Code',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    createEmployeeBtn: 'Create Employee',

    statsTitle: 'Reports, Accounting & History',
    periodDay: 'Day',
    periodWeek: 'Week (7d)',
    periodMonth: 'Month (30d)',
    periodAll: 'All history',
    comptaSectionTitle: 'Accounting · Cashier Summary & Tax Report',
    exportTaxPdfBtn: 'Export Tax PDF',

    hotelTitle: 'Hotel Module · Front Desk, Rooms & Housekeeping',
    cleaningTasksTitle: 'My Housekeeping Tasks',
    tabRooms: 'Rooms',
    tabReservations: 'Reservations',
    tabCleaning: 'Housekeeping',
    tabToClean: 'To Clean',
  },

  ar: {
    appName: 'EFA RESTO-LIVRO',
    refresh: 'تحديث',
    refreshing: 'جاري التحديث...',
    signOut: 'تسجيل الخروج',
    signOutShort: 'خروج',
    close: 'إغلاق',
    cancel: 'إلغاء',
    confirm: 'تأكيد',
    save: 'حفظ',
    delete: 'حذف',
    yes: 'نعم',
    no: 'لا',
    search: 'بحث',
    back: 'رجوع',
    done: 'إنهاء',
    language: 'اللغة',
    langName: 'العربية',
    switchPin: 'تبديل (PIN)',
    configTeamBtn: 'الإعدادات / الفريق',
    configTeamShort: 'الفريق',
    readOnlyMode: 'وضع القراءة فقط',
    regularizeNow: 'تفعيل الاشتراك الآن',
    navServeur: 'الطلبات',
    navCaisse: 'الصندوق',
    navCuisineBar: 'المطبخ / البار',
    navBar: 'البار',
    navLivraisons: 'التوصيل',
    navMesLivraisons: 'توصيلاتي',
    navHotel: 'الفندق',
    navTableReservations: 'حجز الطاولات',
    navMesTaches: 'مهامي',
    navConfigEquipe: 'الإعدادات / الفريق',
    navStockMenu: 'المخزون والقائمة',
    navBilanCompta: 'التقارير والمحاسبة',
    trialUntil: 'فترة تجريبية مجانية حتى',
    planActive: 'باقة {formule} مفعلة',

    saasPlans: 'الباقات',
    trial7Days: 'تجربة 7 أيام',
    empPinNav: 'دخول الموظف (PIN)',
    startTrial: 'ابدأ التجربة المجانية',
    tabPatron: 'المالك',
    tabEmployes: 'الموظفون',
    tabCreateEtab: 'إنشاء مطعم',
    patronLoginTitle: 'دخول المالك',
    patronLoginSub: 'خاص بصاحب المنشأة (البريد الإلكتروني وكلمة المرور).',
    emailLabel: 'البريد الإلكتروني',
    passwordLabel: 'كلمة المرور',
    connecting: 'جاري الدخول...',
    loginPatronBtn: 'تسجيل الدخول (المالك)',
    createEtabTitle: 'إنشاء منشأة جديدة',
    createEtabSub: '7 أيام تجربة مجانية فورية بدون بطاقة بنكية.',
    emailPatronLabel: 'بريد المالك',
    etabNameLabel: 'اسم المطعم / المنشأة',
    patronNameLabel: 'الاسم الكامل للمالك',
    phoneLabel: 'رقم الهاتف',
    cityLabel: 'المدينة',
    planLabel: 'الباقة المختارة',
    languagePrefLabel: 'لغة التطبيق',
    genderLabel: 'الجنس',
    maleLabel: 'رجل',
    femaleLabel: 'امرأة',
    creatingEtab: 'جاري الإنشاء...',
    createAndActivateBtn: 'إنشاء وتفعيل 7 أيام مجانية',
    empLoginTitle: 'دخول الموظف',
    empLoginSub: 'بدون بريد إلكتروني: أدخل رمز المنشأة والرمز السري المكون من 4 أرقام.',
    showListBtn: 'عرض',
    directPinTitle: 'دخول مباشر برمز المنشأة + PIN',
    pinLabel: 'الرمز السري (4 أرقام)',
    clearPin: 'مسح',
    verifying: 'جاري التحقق...',
    enterBtn: 'دخول',
    heroBadge: 'منصة متعددة المنشآت · بار · مطعم · توصيل · فندق',
    heroTitle: 'أدر الصندوق والمطبخ والمخزون والتوصيل والغرف من مكان واحد.',
    heroDesc:
      'تحصيل نقدي وبطاقة بنكية ودفع عبر الهاتف، خصم تلقائي للمخزون وعمل بدون إنترنت على الهاتف والكمبيوتر.',
    payBtn: 'دفع',

    orderTakingTitle: 'تسجيل الطلبات',
    orderStatusTitle: 'حالة طلباتي',
    history24Title: 'السجل (24 ساعة)',
    tabOrder: 'طلب جديد',
    tabOrderStatus: 'حالة الطلبات',
    tabHistory: 'السجل',
    filterAll: 'الكل',
    filterMenuDuJour: 'قائمة اليوم',
    filterDrinks: 'مشروبات',
    filterDishes: 'أطباق',
    filterGrills: 'مشويات',
    sendToCashier: 'إرسال إلى الصندوق',
    sending: 'جاري الإرسال...',
    clearCart: 'إفراغ',
    cartTitle: 'الطلب الحالي',
    serviceType: 'نوع الخدمة',
    tableLabel: 'طاولة',
    terraceLabel: 'تراس',
    takeawayLabel: 'سفري',
    roomLabel: 'غرفة',
    notePlaceholder: 'ملاحظة للمطبخ / البار...',
    whatsappMenuDuJour: 'إرسال قائمة اليوم واتساب',
    downloadMenuImg: 'تحميل صورة القائمة',
    menuImgDownloaded: 'تم تحميل صورة قائمة اليوم لمشاركتها عبر واتساب.',
    clientNameOptLabel: 'اسم العميل (اختياري)',
    clientWaNumberOptLabel: 'رقم واتساب العميل (اختياري)',
    sendWhatsAppBtn: 'واتساب',
    clientLabel: 'العميل',
    waCollectedLabel: 'رقم واتساب المسجل',
    waAutoSendHint: 'الرقم متوفر: يتم تحميل PDF وفتح واتساب مباشرة.',
    typeHotelLabel: 'فندق',
    typeRestoLabel: 'مطعم',

    caisseTitle: 'الصندوق والتحصيل',
    todayReceipts: 'مبيعات اليوم',
    tabToProcess: 'قيد الانتظار',
    tabHistory24h: 'سجل 24 ساعة',
    tabCompta: 'المحاسبة',
    tabCredit: 'الآجل',
    noPendingOrders: 'لا توجد طلبات قيد الانتظار',
    totalToCollect: 'المبلغ المطلوب',
    validateAndBon: 'تأكيد وإصدار الوصل',
    viewBon: 'عرض الوصل',
    collectBtn: 'تحصيل',
    bonPendingStatus: 'وصل بانتظار الدفع',
    bonKeepPendingNote: 'بعد الطباعة أو تحميل PDF يبقى الوصل قيد الانتظار حتى التحصيل.',
    printBtn: 'طباعة',
    downloadPdfBtn: 'تحميل PDF',
    sendWhatsAppClientBtn: 'إرسال عبر واتساب للعميل',
    whatsappClientTitle: 'إرسال الوصل عبر واتساب للعميل',
    whatsappClientNumberLabel: 'رقم واتساب العميل',
    whatsappClientNameLabel: 'اسم العميل (اختياري)',
    whatsappSendAndSaveBtn: 'تحميل PDF وفتح واتساب',
    whatsappSavedNote: 'تم حفظ العميل في قائمة عملاء واتساب وتحميل ملف PDF.',
    printFallbackPdfNote: 'الطباعة محظورة على هذا الجهاز: تم تحميل PDF (72مم) تلقائياً للواتساب.',
    ticketSavedTitle: 'تم تسجيل وصل الدفع',
    totalDay: 'إجمالي اليوم',
    totalWeek: 'إجمالي الأسبوع (7 أيام)',
    totalMonth: 'إجمالي الشهر (30 يوماً)',
    downloadTaxPdf: 'تحميل تقرير الضرائب PDF',

    kitchenBarTitle: 'شاشة المطبخ والبار',
    viewAll: 'عرض الكل',
    kitchenZone: 'المطبخ (أطباق/مشويات)',
    barZone: 'البار (مشروبات)',
    startPrep: 'قيد التحضير',
    markReady: 'جاهز للتقديم',
    markServed: 'تم التسليم',
    noKitchenOrders: 'لا توجد طلبات للتحضير',

    deliveriesTitle: 'التوصيل ومتابعة السائقين',
    myDeliveriesTitle: 'توصيلاتي',
    filterAllDel: 'الكل',
    filterToDeliver: 'بانتظار التوصيل',
    filterInProgress: 'في الطريق',
    filterDelivered: 'تم التوصيل',
    newDeliveryBtn: 'توصيل جديد',
    startDeliveryBtn: 'بدء التوصيل',
    markDeliveredBtn: 'تأكيد التسليم',

    stockMenuTitle: 'المخزون والقائمة',
    tabMenu: 'القائمة',
    tabStock: 'المخزون',
    tabClientsWa: 'عملاء واتساب',
    tabSubscriptions: 'الباقات والاشتراك',
    addToMenuBtn: 'إضافة للقائمة',
    newIngredientBtn: 'مادة / مشروب جديد',
    restockBtn: 'تزويد المخزون',
    menuDuJourShareBoxTitle: 'نشر قائمة اليوم عبر واتساب',
    menuDuJourShareBoxDesc:
      'أرسل أطباق اليوم مع الأسعار بنقرة واحدة أو حمّل صورة القائمة لحالات واتساب وقوائم البث.',
    waClientsTitle: 'عملاء واتساب المسجلون',
    waClientsDesc: 'الأرقام المحفوظة من الفواتير والتوصيل. أعد التواصل مع عملائك مباشرة عبر واتساب.',
    waRelanceBtn: 'مراسلة واتساب',
    waAddClientBtn: 'إضافة عميل',
    waExportCsvBtn: 'تصدير CSV',
    waNoClients: 'لا يوجد عملاء واتساب مسجلون حالياً.',

    teamConfigTitle: 'الإعدادات / فريقي',
    etabCodeLabel: 'رمز المنشأة',
    copyBtn: 'نسخ',
    copiedBtn: 'تم النسخ',
    createEmployeeBtn: 'إضافة موظف',

    statsTitle: 'التقارير والمحاسبة والسجل',
    periodDay: 'اليوم',
    periodWeek: 'الأسبوع (7 أيام)',
    periodMonth: 'الشهر (30 يوماً)',
    periodAll: 'كل السجل',
    comptaSectionTitle: 'المحاسبة · ملخص الصندوق وتقرير الضرائب',
    exportTaxPdfBtn: 'تصدير PDF للضرائب',

    hotelTitle: 'وحدة الفندق · الاستقبال والغرف والتدبير المنزلي',
    cleaningTasksTitle: 'مهام التنظيف',
    tabRooms: 'الغرف',
    tabReservations: 'الحجوزات',
    tabCleaning: 'التنظيف',
    tabToClean: 'بحاجة لتنظيف',
  },
} as const;

export type TranslationKey = keyof typeof TRANSLATIONS.fr;

const ROLE_TRANSLATIONS: Record<AppLang, Record<RoleType, {m: string; f: string}>> = {
  fr: {
    super_admin: {m: ROLE_LABELS.super_admin, f: ROLE_LABELS_FEMME.super_admin},
    patron: {m: ROLE_LABELS.patron, f: ROLE_LABELS_FEMME.patron},
    serveur: {m: ROLE_LABELS.serveur, f: ROLE_LABELS_FEMME.serveur},
    caissier: {m: ROLE_LABELS.caissier, f: ROLE_LABELS_FEMME.caissier},
    cuisinier: {m: ROLE_LABELS.cuisinier, f: ROLE_LABELS_FEMME.cuisinier},
    barman: {m: ROLE_LABELS.barman, f: ROLE_LABELS_FEMME.barman},
    livreur: {m: ROLE_LABELS.livreur, f: ROLE_LABELS_FEMME.livreur},
    menage: {m: ROLE_LABELS.menage, f: ROLE_LABELS_FEMME.menage},
    receptionniste: {m: ROLE_LABELS.receptionniste, f: ROLE_LABELS_FEMME.receptionniste},
    gerant: {m: ROLE_LABELS.gerant, f: ROLE_LABELS_FEMME.gerant},
  },
  en: {
    super_admin: {m: 'Super-Admin', f: 'Super-Admin'},
    patron: {m: 'Owner', f: 'Owner'},
    serveur: {m: 'Waiter', f: 'Waitress'},
    caissier: {m: 'Cashier', f: 'Cashier'},
    cuisinier: {m: 'Chef', f: 'Chef'},
    barman: {m: 'Bartender', f: 'Bartender'},
    livreur: {m: 'Driver', f: 'Driver'},
    menage: {m: 'Housekeeper', f: 'Housekeeper'},
    receptionniste: {m: 'Receptionist', f: 'Receptionist'},
    gerant: {m: 'Manager', f: 'Manager'},
  },
  ar: {
    super_admin: {m: 'مدير النظام', f: 'مديرة النظام'},
    patron: {m: 'المالك', f: 'المالكة'},
    serveur: {m: 'نادل', f: 'نادلة'},
    caissier: {m: 'أمين صندوق', f: 'أمينة صندوق'},
    cuisinier: {m: 'طاهٍ', f: 'طاهية'},
    barman: {m: 'ساقي بار', f: 'ساقية بار'},
    livreur: {m: 'سائق توصيل', f: 'سائقة توصيل'},
    menage: {m: 'عامل نظافة', f: 'عاملة نظافة'},
    receptionniste: {m: 'موظف استقبال', f: 'موظفة استقبال'},
    gerant: {m: 'مدير', f: 'مديرة'},
  },
};

export function getTranslatedRoleLabel(
  role: RoleType | string,
  sexe?: SexeType | string | null,
  lang: AppLang = 'fr'
): string {
  const entry = ROLE_TRANSLATIONS[lang]?.[role as RoleType];
  if (!entry) return String(role);
  return sexe === 'femme' ? entry.f : entry.m;
}

interface I18nContextValue {
  lang: AppLang;
  setLang: (next: AppLang) => void;
  isRtl: boolean;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  roleLabel: (role: RoleType | string, sexe?: SexeType | string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLang(): AppLang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'fr' || saved === 'en' || saved === 'ar') return saved;
  } catch {
    // Ignore storage issues
  }
  return 'fr';
}

export const I18nProvider: React.FC<{children: React.ReactNode}> = ({children}) => {
  const [lang, setLangState] = useState<AppLang>(readInitialLang);

  const setLang = useCallback((next: AppLang) => {
    setLangState(next);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    }
  }, [lang]);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => {
      let text: string = TRANSLATIONS[lang]?.[key] || TRANSLATIONS.fr[key] || String(key);
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replace(`{${k}}`, String(v));
        }
      }
      return text;
    },
    [lang]
  );

  const roleLabel = useCallback(
    (role: RoleType | string, sexe?: SexeType | string | null) =>
      getTranslatedRoleLabel(role, sexe, lang),
    [lang]
  );

  const value = useMemo(
    () => ({
      lang,
      setLang,
      isRtl: lang === 'ar',
      t,
      roleLabel,
    }),
    [lang, setLang, t, roleLabel]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      lang: 'fr',
      setLang: () => undefined,
      isRtl: false,
      t: (key) => TRANSLATIONS.fr[key] || String(key),
      roleLabel: (role, sexe) => getTranslatedRoleLabel(role, sexe, 'fr'),
    };
  }
  return ctx;
}

export const LanguageSwitcher: React.FC<{className?: string}> = ({className = ''}) => {
  const {lang, setLang} = useI18n();
  const options: Array<{id: AppLang; label: string}> = [
    {id: 'fr', label: 'FR'},
    {id: 'en', label: 'EN'},
    {id: 'ar', label: 'AR'},
  ];

  return (
    <div
      dir="ltr"
      role="group"
      aria-label="Langue / Language / اللغة"
      className={`inline-flex items-center rounded-xl border border-stone-200 bg-stone-100 p-0.5 shrink-0 ${className}`}
    >
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          onClick={() => setLang(opt.id)}
          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors min-h-[34px] ${
            lang === opt.id
              ? 'bg-[#0E8A55] text-white shadow-xs'
              : 'text-stone-600 hover:text-[#161614]'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
};
