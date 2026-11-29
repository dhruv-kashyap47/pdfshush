/**
 * The ground-truth corpus.
 *
 * Every fixture declares what it is testing, the language model it needs, and
 * the damage applied after rendering. Text is real prose rather than random
 * characters: Tesseract's language model is part of what is being measured, and
 * nonsense would score it unfairly.
 *
 * `layer` records the narrowest text-layer encoding that can carry the fixture:
 *   'ascii'   -- any font
 *   'winansi' -- Latin-1 + typographic punctuation (the current Helvetica layer)
 *   'unicode' -- Latin Extended-A / Cyrillic: needs an embedded subset font
 */

const ENGLISH_LETTER = [
  { t: 'h1', text: 'Northwind Logistics' },
  { t: 'p', text: '1420 Harbor Way, Suite 300, Oakland, California 94607' },
  { t: 'rule' },
  { t: 'p', text: 'March 14, 2026' },
  { t: 'p', text: 'Ms. Elaine Whitfield' },
  { t: 'p', text: 'Director of Operations, Calder Freight Systems' },
  { t: 'p', text: '88 Millbrook Avenue, Portland, Oregon 97205' },
  { t: 'spacer', h: 8 },
  { t: 'p', text: 'Dear Ms. Whitfield,' },
  {
    t: 'p',
    text:
      'Thank you for your order of twelve refrigerated containers for the spring produce season. We have reserved the equipment and confirmed routing through the Oakland and Tacoma terminals. The first shipment is scheduled to depart on April 2 and should arrive in Portland within thirty-six hours.',
  },
  {
    t: 'p',
    text:
      'Please note that the temperature range you requested, between 34 and 38 degrees Fahrenheit, requires a pre-cooling period of at least four hours before loading. Our dock supervisor will call your warehouse the day before pickup to coordinate the schedule and to confirm that the loading bay is clear.',
  },
  {
    t: 'p',
    text:
      'The attached schedule lists each container, its seal number, and the estimated arrival time at your distribution center. If any of these details need to change, contact our dispatch desk before March 28 so the reservation can be adjusted without a penalty.',
  },
  { t: 'p', text: 'Sincerely,' },
  { t: 'spacer', h: 14 },
  { t: 'p', text: 'Marcus Adeyemi' },
  { t: 'p', text: 'Account Manager, Northwind Logistics' },
];

const INVOICE = [
  { t: 'h1', text: 'Harborview Office Supply' },
  { t: 'p', text: 'Invoice 2026-04817' },
  { t: 'p', text: 'Billed to: Larkin and Doyle, 2200 Fourth Street, Berkeley, CA 94710' },
  { t: 'p', text: 'Invoice date: 09 February 2026    Payment due: 11 March 2026' },
  { t: 'spacer', h: 6 },
  {
    t: 'table',
    head: ['Item', 'Quantity', 'Unit price', 'Amount'],
    widths: [0.46, 0.14, 0.2, 0.2],
    rows: [
      ['Copy paper, letter, 20 lb', '24', '8.40', '201.60'],
      ['Toner cartridge, black', '6', '74.25', '445.50'],
      ['File folders, legal', '40', '12.80', '512.00'],
      ['Staples, 24/6', '18', '3.15', '56.70'],
      ['Shipping and handling', '1', '24.00', '24.00'],
    ],
  },
  { t: 'p', text: 'Subtotal 1,239.80    Tax 108.48    Total due 1,348.28' },
  {
    t: 'p',
    text:
      'Payment is accepted by bank transfer to account 8841 2290 5517. Please quote the invoice number with your remittance. A late fee of 1.5 percent per month applies to balances outstanding after the due date.',
  },
  { t: 'small', text: 'Questions about this invoice: accounts@harborview.example or 510-555-0148.' },
];

const REPORT = [
  { t: 'h1', text: 'Quarterly Review of Terminal Throughput' },
  { t: 'p', text: 'Prepared by the Operations Research Group, 31 March 2026' },
  { t: 'rule' },
  { t: 'h2', text: 'Summary' },
  {
    t: 'p',
    text:
      'Container throughput rose by eleven percent against the same quarter last year, driven mostly by the addition of a second rail spur and by a shorter dwell time for import boxes. The gain was partly offset by congestion during the two weeks when the yard crane was out of service for scheduled maintenance.',
  },
  { t: 'h2', text: 'Method' },
  {
    t: 'columns',
    gap: 22,
    cols: [
      [
        {
          t: 'p',
          text:
            'Gate records were matched against vessel manifests for every import and export movement between January and March. Records that failed to reconcile were reviewed by hand rather than discarded, because the majority turned out to be timing differences rather than errors.',
        },
        {
          t: 'p',
          text:
            'Turnaround was measured from the moment a truck entered the gate to the moment it cleared the exit scale. Median values are reported instead of averages, since a small number of unusually long visits distort the mean.',
        },
      ],
      [
        {
          t: 'p',
          text:
            'Dwell time for import containers fell from four and a half days to three and a quarter days. Export boxes were unchanged at just under two days, which suggests the rail spur helped the inbound side far more than the outbound side of the terminal.',
        },
        {
          t: 'p',
          text:
            'The yard crane outage cost an estimated one hundred and forty moves, or about two percent of the quarter. A replacement part has been ordered and a maintenance window has been reserved for June.',
        },
      ],
    ],
  },
  { t: 'h2', text: 'Recommendation' },
  {
    t: 'p',
    text:
      'Continue the rail expansion and add a third gate lane before the summer peak. The data does not support a fourth lane: gate queues cleared within nine minutes on all but four days of the quarter.',
  },
];

const DENSE_FOOTNOTES = [
  { t: 'h1', text: 'Notes on Measurement Error' },
  {
    t: 'p',
    text:
      'The following observations concern instruments that report a value at fixed intervals, where the interval itself is uncertain and the reading is rounded before it is recorded.',
  },
  { t: 'rule' },
  { t: 'small', text: '1. Rounding. A reading reported to three decimals carries an error of at most five ten-thousandths, which is negligible against the tolerance of the instrument.' },
  { t: 'small', text: '2. Drift. Thermal drift was measured over eight hours and did not exceed two parts per million after the first thirty minutes of warm-up.' },
  { t: 'small', text: '3. Aliasing. Sampling below twice the highest frequency present produces spurious low-frequency components that are difficult to distinguish from real signal.' },
  { t: 'small', text: '4. Calibration. The reference mass was compared against a standard traceable to the national laboratory on 12 January and again on 3 July.' },
  { t: 'small', text: '5. Hysteresis. Repeated loading and unloading showed a spread of 0.4 percent of full scale, consistent with the manufacturer specification.' },
  { t: 'small', text: '6. Temperature. All values were corrected to 20 degrees Celsius using the coefficient supplied with the certificate.' },
  { t: 'small', text: '7. Uncertainty. The expanded uncertainty is reported at a coverage factor of two, corresponding to roughly ninety-five percent confidence.' },
  { t: 'small', text: '8. Rejection. Readings that differed from the running median by more than four standard deviations were re-measured rather than discarded.' },
  { t: 'small', text: '9. Linearity. The response was linear within 0.2 percent from ten percent to ninety percent of the rated range.' },
  { t: 'small', text: '10. Resolution. The display resolves to one microgram, but the repeatability of the balance is closer to five micrograms.' },
];

const FORM = [
  { t: 'h1', text: 'Employment Eligibility Verification' },
  { t: 'p', text: 'Complete each field in block capitals using black ink.' },
  { t: 'rule' },
  {
    t: 'form',
    labelWidthPt: 132,
    size: 10.2,
    rows: [
      ['Family name', 'OKONKWO'],
      ['Given name', 'ADAEZE'],
      ['Middle initial', 'N'],
      ['Date of birth', '17 04 1991'],
      ['Social security number', '447 22 8810'],
      ['Address', '77 CEDAR LANE, AKRON, OHIO 44308'],
      ['Citizenship status', 'LAWFUL PERMANENT RESIDENT'],
      ['Alien registration number', 'A 088 441 207'],
      ['Passport number', 'P 6642 9183'],
      ['Date employed', '02 09 2026'],
    ],
  },
  {
    t: 'small',
    text:
      'I attest, under penalty of perjury, that the information I have provided is true and correct to the best of my knowledge.',
  },
  { t: 'small', text: 'Signature: A. Okonkwo    Date: 02 September 2026' },
];

const RECEIPT = [
  { t: 'h1', text: 'MERIDIAN HARDWARE' },
  { t: 'p', text: '18 CORNER STREET' },
  { t: 'p', text: 'TEL 0161 555 0132' },
  { t: 'rule' },
  { t: 'lines', size: 8, font: 'BenchMono', lines: ['2x WOOD SCREW 4X40   3.98', '1x HINGE PACK       12.50', '1x WOOD GLUE 250ML   6.75', '3x SANDING DISC     1.20'] },
  { t: 'rule' },
  { t: 'lines', size: 8, font: 'BenchMono', lines: ['SUBTOTAL           22.03', 'VAT 20%             4.41', 'TOTAL              26.44'] },
  { t: 'rule' },
  { t: 'lines', size: 8, font: 'BenchMono', lines: ['CARD **** 4471     26.44', 'AUTH 008421'] },
  { t: 'p', text: 'THANK YOU FOR YOUR CUSTOM' },
];

const NUMBERS = [
  { t: 'h1', text: 'Reference Figures' },
  {
    t: 'p',
    text:
      'The table below records values used in the audit. Digits, thousands separators and decimal marks are the part of this page most likely to be misread, so it is kept deliberately dense.',
  },
  {
    t: 'table',
    head: ['Reference', 'Value', 'Recorded', 'Variance'],
    widths: [0.28, 0.26, 0.26, 0.2],
    rows: [
      ['INV-2026-00418', '1,204,880.55', '1,204,880.55', '0.00'],
      ['INV-2026-00419', '98,440.10', '98,410.10', '-30.00'],
      ['INV-2026-00420', '7,530.00', '7,530.00', '0.00'],
      ['INV-2026-00421', '214,997.32', '214,997.23', '-0.09'],
      ['PO-8841-A', '12,000.00', '12,000.00', '0.00'],
    ],
  },
  {
    t: 'p',
    text:
      'Contract 8841-C was signed on 27 January 2026 and expires on 31 December 2027. Interest accrues at 4.75 percent, compounded monthly, and is payable on the first business day of each quarter.',
  },
];

/* ---------------------------------------------------------------- scripts */

const GERMAN = [
  { t: 'h1', text: 'Bericht über die Straßeninstandsetzung' },
  { t: 'p', text: 'Gemeinde Grünwald, 14. März 2026' },
  {
    t: 'p',
    text:
      'Die Instandsetzung der Hauptstraße zwischen der Mühlenbrücke und dem örtlichen Friedhof ist planmäßig abgeschlossen worden. Für die Bauarbeiten wurden insgesamt vierzehn Wochen benötigt, obwohl ursprünglich nur zehn Wochen vorgesehen waren.',
  },
  {
    t: 'p',
    text:
      'Die Verzögerung entstand durch die unerwartet schwierigen Bodenverhältnisse im Bereich der Brücke sowie durch die notwendige Verlegung einer Wasserleitung. Die zusätzlichen Kosten von etwa 380.000 Euro werden aus dem Straßenbauhaushalt gedeckt.',
  },
  {
    t: 'p',
    text:
      'Bürgerinnen und Bürger können Fragen an das Bauamt richten. Die Sprechstunde findet jeden Dienstag und Donnerstag zwischen neun und zwölf Uhr statt; außerhalb dieser Zeiten empfiehlt sich eine schriftliche Anmeldung.',
  },
];

const FRENCH = [
  { t: 'h1', text: 'Rapport sur la qualité de l’eau' },
  { t: 'p', text: 'Communauté de communes du Val-de-Loire, le 8 avril 2026' },
  {
    t: 'p',
    text:
      'Les analyses réalisées au cours du premier trimestre confirment que l’eau distribuée respecte l’ensemble des paramètres réglementaires. Les prélèvements ont été effectués à dix-huit points du réseau, dont quatre situés en zone rurale où la pression reste plus faible.',
  },
  {
    t: 'p',
    text:
      'Aucune contamination bactériologique n’a été détectée. La teneur en nitrates demeure inférieure au seuil de cinquante milligrammes par litre, bien qu’une légère hausse ait été observée près des parcelles agricoles à l’est de la commune.',
  },
  {
    t: 'p',
    text:
      'Un prélèvement supplémentaire a été programmé pour le mois de juin. En cas d’écart, la commune informera les habitants par affichage et par courrier électronique dans un délai de quarante-huit heures.',
  },
];

const SPANISH = [
  { t: 'h1', text: 'Informe sobre el estado de la biblioteca' },
  { t: 'p', text: 'Ayuntamiento de Peñafiel, 12 de mayo de 2026' },
  {
    t: 'p',
    text:
      'La biblioteca municipal reabrirá sus puertas el próximo lunes tras cuatro meses de obras. Se ha renovado la instalación eléctrica, se ha sustituido la calefacción y se ha ampliado la sala de lectura infantil, que ahora dispone de treinta y seis puestos.',
  },
  {
    t: 'p',
    text:
      'El catálogo se ha actualizado con más de mil doscientos volúmenes nuevos. Además, se ha puesto en marcha un servicio de préstamo electrónico que permite consultar revistas y periódicos desde cualquier dispositivo con conexión a internet.',
  },
  {
    t: 'p',
    text:
      'El horario será de nueve de la mañana a ocho de la tarde, de lunes a viernes, y de diez a dos los sábados. Durante el mes de agosto el servicio permanecerá cerrado por vacaciones del personal.',
  },
];

const ITALIAN = [
  { t: 'h1', text: 'Relazione sull’attività dell’officina' },
  { t: 'p', text: 'Comune di San Gimignano, 3 giugno 2026' },
  {
    t: 'p',
    text:
      'L’officina comunale ha eseguito più di trecento interventi nel corso dell’ultimo anno. La maggior parte delle richieste ha riguardato la manutenzione degli impianti di illuminazione pubblica, seguita dalla riparazione delle panchine e delle recinzioni dei giardini.',
  },
  {
    t: 'p',
    text:
      'Si segnala tuttavia una crescente difficoltà nel reperire alcuni componenti elettrici, con tempi di consegna che in certi casi superano le otto settimane. Per questo motivo è stato costituito un magazzino di scorta per i pezzi più richiesti.',
  },
  {
    t: 'p',
    text:
      'Le segnalazioni dei cittadini possono essere inviate all’ufficio tecnico oppure registrate presso lo sportello del piano terra, aperto dal lunedì al venerdì dalle otto alle tredici.',
  },
];

const PORTUGUESE = [
  { t: 'h1', text: 'Relatório de conservação do património' },
  { t: 'p', text: 'Câmara Municipal de Évora, 21 de julho de 2026' },
  {
    t: 'p',
    text:
      'As obras de conservação da igreja de São Brás tiveram início na passada segunda-feira e deverão prolongar-se por seis meses. A intervenção incide sobretudo na cobertura, nas caixilharias e no sistema de drenagem das águas pluviais.',
  },
  {
    t: 'p',
    text:
      'Durante os trabalhos, o acesso ao interior do edifício estará condicionado. As celebrações religiosas serão transferidas para a capela da misericórdia, cuja lotação é, no entanto, bastante inferior à da igreja matriz.',
  },
  {
    t: 'p',
    text:
      'A empreitada foi adjudicada por 412 mil euros, dos quais 60 por cento são financiados por fundos comunitários. A fiscalização será assegurada por uma equipa de três arquitetos e um engenheiro civil.',
  },
];

const DUTCH = [
  { t: 'h1', text: 'Verslag van de werkzaamheden aan de kade' },
  { t: 'p', text: 'Gemeente Hoorn, 5 augustus 2026' },
  {
    t: 'p',
    text:
      'De werkzaamheden aan de kade bij de Oosterhaven zijn in de afgelopen weken voorspoedig verlopen. De beschadigde beschoeiing is vervangen en de walkant is opnieuw bestraat. Fietsers kunnen sinds vorige week weer gebruikmaken van het fietspad.',
  },
  {
    t: 'p',
    text:
      'Enkele bewoners hebben gevraagd om extra verlichting ter hoogte van de aanlegsteiger. Dit verzoek wordt meegenomen in de volgende fase, waarin ook de bankjes en de afvalbakken worden vernieuwd.',
  },
  {
    t: 'p',
    text:
      'De gemeente verwacht dat alle werkzaamheden voor het einde van september zijn afgerond. Tijdens de uitvoering blijft de doorgang voor voetgangers gegarandeerd, zij het met een kleine omleiding.',
  },
];

const POLISH = [
  { t: 'h1', text: 'Sprawozdanie z przebudowy ulicy Źródlanej' },
  { t: 'p', text: 'Gmina Łódź, 9 września 2026 r.' },
  {
    t: 'p',
    text:
      'Przebudowa ulicy Źródlanej została zakończona zgodnie z harmonogramem. W ramach prac wymieniono nawierzchnię, wybudowano chodnik oraz zamontowano nowe oświetlenie. Mieszkańcy mogą już korzystać z całej szerokości jezdni.',
  },
  {
    t: 'p',
    text:
      'Największą trudnością okazało się odwodnienie terenu w pobliżu skrzyżowania z ulicą Świętokrzyską. Konieczne było wykonanie dodatkowego drenażu, co zwiększyło koszt zadania o około 120 tysięcy złotych.',
  },
  {
    t: 'p',
    text:
      'Zgodnie z umową wykonawca pozostaje odpowiedzialny za naprawę usterek przez pięć lat. Zgłoszenia można składać w biurze obsługi mieszkańca w poniedziałki i środy w godzinach od ósmej do szesnastej.',
  },
];

const TURKISH = [
  { t: 'h1', text: 'Şehir içi ulaşım raporu' },
  { t: 'p', text: 'Çankaya Belediyesi, 16 Ekim 2026' },
  {
    t: 'p',
    text:
      'Yeni tramvay hattının ilk bölümü geçtiğimiz hafta hizmete açıldı. Hat, şehir merkezini üniversite kampüsüne bağlıyor ve günde ortalama yirmi bin yolcu taşımayı hedefliyor. İlk günlerde seferler zamanında gerçekleşti.',
  },
  {
    t: 'p',
    text:
      'Yolcuların en çok şikâyet ettiği konu, durak sayısının azlığı oldu. Belediye yetkilileri, ikinci etap çalışmalarının tamamlanmasının ardından dört ek durak yapılacağını açıkladı. Ayrıca gece seferlerinin hafta sonu da düzenlenmesi planlanıyor.',
  },
  {
    t: 'p',
    text:
      'Bilet ücretleri öğrenciler için indirimli olacak. Aylık abonman kartı başvuruları, kimlik belgesi ve öğrenci belgesiyle birlikte ilçe merkezlerinden yapılabilir.',
  },
];

const CZECH = [
  { t: 'h1', text: 'Zpráva o rekonstrukci školní budovy' },
  { t: 'p', text: 'Město Český Krumlov, 11. listopadu 2026' },
  {
    t: 'p',
    text:
      'Rekonstrukce hlavní budovy základní školy byla dokončena v plánovaném termínu. Během prací byly vyměněny rozvody elektřiny, opravena střecha a zřízena nová učebna přírodních věd s laboratorními stoly.',
  },
  {
    t: 'p',
    text:
      'Žáci se do budovy vrátí v pondělí. Výuka bude probíhat podle běžného rozvrhu, pouze tělesná výchova se po dobu tří týdnů uskuteční v tělocvičně sousední školy, protože podlaha v nové hale ještě potřebuje zaschnout.',
  },
  {
    t: 'p',
    text:
      'Celkové náklady dosáhly přibližně čtyřiceti dvou milionů korun. Město uhradilo třetinu z vlastního rozpočtu, zbytek pokryla dotace z krajského programu pro obnovu školských zařízení.',
  },
];

const RUSSIAN = [
  { t: 'h1', text: 'Отчёт о состоянии городских дорог' },
  { t: 'p', text: 'Администрация города Твери, 14 апреля 2026 года' },
  {
    t: 'p',
    text:
      'В течение первого квартала был выполнен ямочный ремонт на двадцати семи участках общей протяжённостью около восемнадцати километров. Работы проводились преимущественно в ночное время, чтобы не затруднять движение транспорта в часы пик.',
  },
  {
    t: 'p',
    text:
      'Наиболее сложным оказался участок у моста через Волгу, где требовалась полная замена верхнего слоя покрытия. Движение по мосту не прекращалось: ремонт вели по половинам проезжей части с ограничением скорости до сорока километров в час.',
  },
  {
    t: 'p',
    text:
      'Замечания и предложения жителей принимаются в комитете по благоустройству ежедневно, кроме воскресенья, с девяти до восемнадцати часов. Обращения можно также направить через официальный портал администрации.',
  },
];

const UKRAINIAN = [
  { t: 'h1', text: 'Звіт про ремонт центральної площі' },
  { t: 'p', text: 'Львівська міська рада, 6 травня 2026 року' },
  {
    t: 'p',
    text:
      'Ремонт центральної площі триває за графіком. Уже завершено заміну бруківки на східній частині та встановлено нові ліхтарі. Найближчим часом розпочнеться облаштування пішохідної зони біля фонтану.',
  },
  {
    t: 'p',
    text:
      'Під час робіт виявили залишки давньої кам’яної кладки, які, ймовірно, належать до XVIII століття. Археологи дослідили ділянку та дозволили продовжити будівництво, не змінюючи проєкт.',
  },
  {
    t: 'p',
    text:
      'Мешканців просять користуватися об’їздом через вулицю Галицьку. Автобусні маршрути номер сім і дев’ять тимчасово змінено; актуальний розклад оприлюднено на сайті міської ради.',
  },
];

/* ---------------------------------------------------------------- fixtures */

const letter = (extra = {}) => ({
  page: 'a4',
  dpi: 300,
  blocks: ENGLISH_LETTER,
  ...extra,
});

export const FIXTURES = [
  // --- clean, English -----------------------------------------------------
  {
    id: 'clean-letter',
    group: 'clean',
    lang: 'eng',
    layer: 'winansi',
    label: 'Clean 300 dpi letter',
    ...letter(),
  },
  {
    id: 'clean-invoice',
    group: 'clean',
    lang: 'eng',
    layer: 'winansi',
    label: 'Invoice with ruled table',
    page: 'letter',
    dpi: 300,
    blocks: INVOICE,
  },
  {
    id: 'two-column',
    group: 'layout',
    lang: 'eng',
    layer: 'winansi',
    label: 'Two-column report',
    unordered: true,
    page: 'a4',
    dpi: 300,
    blocks: REPORT,
  },
  {
    id: 'small-print',
    group: 'typography',
    lang: 'eng',
    layer: 'winansi',
    label: '8–9 pt footnotes',
    page: 'a4',
    dpi: 300,
    blocks: DENSE_FOOTNOTES,
  },
  {
    id: 'form-fields',
    group: 'layout',
    lang: 'eng',
    layer: 'winansi',
    label: 'Ruled form with capitals',
    page: 'letter',
    dpi: 300,
    blocks: FORM,
  },
  {
    id: 'receipt',
    group: 'typography',
    lang: 'eng',
    layer: 'ascii',
    label: 'Narrow monospace receipt',
    page: 'receipt',
    dpi: 300,
    marginIn: 0.28,
    blocks: RECEIPT,
  },
  {
    id: 'numbers',
    group: 'typography',
    lang: 'eng',
    layer: 'winansi',
    label: 'Dense figures and dates',
    page: 'a4',
    dpi: 300,
    blocks: NUMBERS,
  },

  // --- same letter, damaged ----------------------------------------------
  {
    id: 'skew-2deg',
    group: 'skew',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, 2° skew',
    ...letter({ degrade: [['skew', 2]] }),
  },
  {
    id: 'skew-5deg',
    group: 'skew',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, 5° skew',
    ...letter({ degrade: [['skew', 5]] }),
  },
  {
    id: 'rotate-90',
    group: 'orientation',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, sideways',
    ...letter({ degrade: [['rotate', 90]] }),
  },
  {
    id: 'rotate-180',
    group: 'orientation',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, upside down',
    ...letter({ degrade: [['rotate', 180]] }),
  },
  {
    id: 'jpeg-q40',
    group: 'compression',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, heavy JPEG',
    ...letter({ degrade: [['jpeg', 40]] }),
  },
  {
    id: 'gauss-noise',
    group: 'noise',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, Gaussian noise',
    ...letter({ degrade: [['noise', 18]] }),
  },
  {
    id: 'speckle',
    group: 'noise',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, salt-and-pepper',
    ...letter({ degrade: [['speckle', 0.004]] }),
  },
  {
    id: 'uneven-light',
    group: 'lighting',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, phone-photo lighting',
    ...letter({ degrade: [['light', {}]] }),
  },
  {
    id: 'fax',
    group: 'capture',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter, fax bilevel',
    ...letter({ degrade: [['fax']] }),
  },
  {
    id: 'low-res',
    group: 'resolution',
    lang: 'eng',
    layer: 'winansi',
    label: 'Letter captured at 900 px wide',
    ...letter({ degrade: [['lowCapture', 900]] }),
  },
  {
    id: 'bad-photo',
    group: 'capture',
    lang: 'eng',
    layer: 'winansi',
    label: 'Photocopy of a photocopy',
    ...letter({ degrade: [['lowCapture', 1000], ['jpeg', 35], ['light', {}], ['skew', 1.5]] }),
  },

  // --- Latin Extended -----------------------------------------------------
  {
    id: 'de-umlauts',
    group: 'script',
    lang: 'deu',
    layer: 'winansi',
    label: 'German umlauts and ß',
    page: 'a4',
    dpi: 300,
    blocks: GERMAN,
  },
  {
    id: 'fr-accents',
    group: 'script',
    lang: 'fra',
    layer: 'winansi',
    label: 'French accents and apostrophes',
    page: 'a4',
    dpi: 300,
    blocks: FRENCH,
  },
  {
    id: 'es-accents',
    group: 'script',
    lang: 'spa',
    layer: 'winansi',
    label: 'Spanish accents and ñ',
    page: 'a4',
    dpi: 300,
    blocks: SPANISH,
  },
  {
    id: 'it-accents',
    group: 'script',
    lang: 'ita',
    layer: 'winansi',
    label: 'Italian accents',
    page: 'a4',
    dpi: 300,
    blocks: ITALIAN,
  },
  {
    id: 'pt-accents',
    group: 'script',
    lang: 'por',
    layer: 'winansi',
    label: 'Portuguese accents and ç',
    page: 'a4',
    dpi: 300,
    blocks: PORTUGUESE,
  },
  {
    id: 'nl-plain',
    group: 'script',
    lang: 'nld',
    layer: 'winansi',
    label: 'Dutch compound words',
    page: 'a4',
    dpi: 300,
    blocks: DUTCH,
  },
  {
    id: 'pl-diacritics',
    group: 'script',
    lang: 'pol',
    layer: 'unicode',
    label: 'Polish ł ą ę ś ź ż ć ń',
    page: 'a4',
    dpi: 300,
    blocks: POLISH,
  },
  {
    id: 'tr-diacritics',
    group: 'script',
    lang: 'tur',
    layer: 'unicode',
    label: 'Turkish ğ ş ı İ',
    page: 'a4',
    dpi: 300,
    blocks: TURKISH,
  },
  {
    id: 'cs-diacritics',
    group: 'script',
    lang: 'ces',
    layer: 'unicode',
    label: 'Czech č ř š ž ě ů',
    page: 'a4',
    dpi: 300,
    blocks: CZECH,
  },
  {
    id: 'ru-cyrillic',
    group: 'script',
    lang: 'rus',
    layer: 'unicode',
    label: 'Russian Cyrillic',
    page: 'a4',
    dpi: 300,
    blocks: RUSSIAN,
  },
  {
    id: 'uk-cyrillic',
    group: 'script',
    lang: 'ukr',
    layer: 'unicode',
    label: 'Ukrainian Cyrillic',
    page: 'a4',
    dpi: 300,
    blocks: UKRAINIAN,
  },
];

export const LANGUAGE_NAMES = {
  eng: 'English',
  deu: 'German',
  fra: 'French',
  spa: 'Spanish',
  ita: 'Italian',
  por: 'Portuguese',
  nld: 'Dutch',
  pol: 'Polish',
  tur: 'Turkish',
  ces: 'Czech',
  rus: 'Russian',
  ukr: 'Ukrainian',
};
