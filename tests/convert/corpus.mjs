/**
 * Conversion benchmark corpus.
 *
 * Each fixture is a page plan, not a file: `build.mjs` draws it as vector text
 * and derives the ground truth from the same blocks. A fixture therefore cannot
 * drift from its own expected output the way a checked-in PDF plus a hand-written
 * expectation can.
 *
 * The documents are deliberately ordinary. They are the shapes the converters
 * are sold for -- a letter, a two-column report, a ruled invoice, a borderless
 * schedule, a form, a styled memo, a page with figures, a long report and a scan
 * -- not torture cases invented to break the layout engine.
 *
 * Block kinds understood by the builder:
 *   h1 h2 h3        heading, level implied by the tag
 *   p               paragraph; `runs` adds inline bold/italic, `text` is plain
 *   list            bulleted or ordered, one truth block per item
 *   table           `head`, `rows`, `widths`, `ruled` (false = whitespace grid)
 *   form            label/value rows with a rule under each value
 *   columns         two columns; truth order is left column then right
 *   image           a real embedded bitmap at `width` x `height` points
 *   rule spacer     decoration only, no text
 */

const QUARTER_REVIEW = [
  { t: 'h1', text: 'Quarterly Operations Review' },
  {
    t: 'p',
    text:
      'Terminal throughput increased by nine percent against the previous quarter, driven by the second rail spur and a shorter dwell time for inbound containers. The gain was partly offset by two weeks of crane maintenance in February.',
  },
  {
    t: 'p',
    text:
      'Gate records were reconciled against vessel manifests for every movement between January and March. Records that failed to reconcile were reviewed by hand rather than discarded, because most turned out to be timing differences.',
  },
  {
    t: 'p',
    text:
      'The yard team recommends keeping the current shift pattern through the summer peak. A third gate lane should be evaluated only after the new scanner is installed and measured for a full month.',
  },
  { t: 'h2', text: 'Actions for the next quarter' },
  {
    t: 'list',
    ordered: true,
    items: [
      'Publish the revised dwell-time target to all carriers.',
      'Replace the yard crane cable during the June window.',
      'Review the gate queue data every Monday morning.',
      'Confirm the rail spur schedule with the operator.',
    ],
  },
  {
    t: 'p',
    text:
      'A written update will follow at the end of June. Questions about this review can be sent to the operations desk.',
  },
];

const TWO_COLUMN = [
  { t: 'h1', text: 'Measuring Dwell Time at Inland Terminals' },
  {
    t: 'p',
    text:
      'Dwell time is the interval between the arrival of a container and its departure from the yard. It is the single number most often quoted in terminal performance reviews, and the one most often measured inconsistently.',
  },
  { t: 'h2', text: 'Method' },
  {
    t: 'columns',
    gap: 20,
    cols: [
      [
        {
          t: 'p',
          text:
            'Arrival is recorded at the gate scale, not at the berth, because the scale is the first point where every container is identified and weighed. Departure is recorded when the truck clears the exit lane.',
        },
        {
          t: 'p',
          text:
            'Visits longer than four days were flagged for manual review. Roughly one in forty fell into that group, and most involved a customs hold rather than a terminal delay.',
        },
      ],
      [
        {
          t: 'p',
          text:
            'Median values are reported instead of averages. A small number of unusually long visits can move an average by half a day while leaving the typical visit unchanged.',
        },
        {
          t: 'p',
          text:
            'The sample covers twelve weeks and eleven thousand movements. Weeks with a public holiday were included but marked, since gate hours were shorter on those days.',
        },
      ],
    ],
  },
  { t: 'h2', text: 'Findings' },
  {
    t: 'p',
    text:
      'Median dwell time fell from four and a half days to three and a quarter days over the period. Export containers were unchanged at just under two days, which suggests the improvement came from the inbound side.',
  },
];

const INVOICE = [
  { t: 'h1', text: 'Harborview Office Supply' },
  {
    t: 'p',
    text: 'Invoice 2026-04817    Billed to: Larkin and Doyle, 2200 Fourth Street, Berkeley, CA 94710',
  },
  { t: 'p', text: 'Invoice date: 09 February 2026    Payment due: 11 March 2026' },
  { t: 'spacer', h: 6 },
  {
    t: 'table',
    ruled: true,
    widths: [0.46, 0.14, 0.2, 0.2],
    head: ['Item', 'Quantity', 'Unit price', 'Amount'],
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
      'Payment is accepted by bank transfer to account 8841 2290 5517. Please quote the invoice number with your remittance.',
  },
];

const SCHEDULE = [
  { t: 'h1', text: 'Shipment Schedule' },
  {
    t: 'p',
    text:
      'The table below lists confirmed departures for the next two weeks. Times are local to the origin terminal.',
  },
  { t: 'spacer', h: 4 },
  {
    t: 'table',
    // No ruling lines: the grid exists only because the columns line up.
    ruled: false,
    widths: [0.2, 0.22, 0.22, 0.2, 0.16],
    head: ['Reference', 'Origin', 'Destination', 'Departure', 'Containers'],
    rows: [
      ['NW-4471', 'Oakland', 'Portland', '02 Apr 06:30', '12'],
      ['NW-4472', 'Oakland', 'Tacoma', '02 Apr 11:15', '8'],
      ['NW-4480', 'Long Beach', 'Phoenix', '03 Apr 05:45', '20'],
      ['NW-4481', 'Long Beach', 'Tucson', '03 Apr 09:10', '14'],
      ['NW-4493', 'Seattle', 'Boise', '04 Apr 07:00', '6'],
      ['NW-4494', 'Seattle', 'Spokane', '04 Apr 13:40', '9'],
    ],
  },
  { t: 'spacer', h: 8 },
  {
    t: 'p',
    text:
      'Any change to a departure time is published at least twelve hours in advance. Carriers should confirm equipment the day before loading.',
  },
];

const STYLED_MEMO = [
  { t: 'h1', text: 'Notes on the Pilot Program' },
  {
    t: 'p',
    runs: [
      { text: 'Quarterly reporting', bold: true },
      { text: ' was consolidated into a single template. The ' },
      { text: 'finance', italic: true },
      { text: ' team now publishes one summary instead of four separate files, and the ' },
      { text: 'regional offices', bold: true, italic: true },
      { text: ' submit their figures through the same form.' },
    ],
  },
  {
    t: 'p',
    runs: [
      { text: 'The pilot ran for ' },
      { text: 'eight weeks', bold: true },
      { text: ' across ' },
      { text: 'six offices', italic: true },
      { text: '. Participation was voluntary, and every office that started the pilot completed it.' },
    ],
  },
  {
    t: 'p',
    text:
      'Feedback was collected in a short survey at the end of the pilot. Most respondents asked for the same change: fewer optional fields, and a clearer example of what a complete submission looks like. Two offices asked for a spreadsheet import, which is under review.',
  },
];

const FIGURES = [
  { t: 'h1', text: 'Platform Occupancy' },
  {
    t: 'p',
    text:
      'The charts below show occupancy by hour for a typical weekday and for a Saturday. Both series exclude maintenance windows.',
  },
  { t: 'spacer', h: 6 },
  { t: 'image', width: 260, height: 140, caption: 'Figure 1. Weekday occupancy by hour.' },
  { t: 'spacer', h: 6 },
  { t: 'image', width: 200, height: 120, caption: 'Figure 2. Saturday occupancy by hour.' },
  { t: 'spacer', h: 6 },
  {
    t: 'p',
    text:
      'Occupancy peaks between seven and nine in the morning on weekdays. Saturday traffic is flatter and about forty percent lower overall.',
  },
];

const ACCESS_FORM = [
  { t: 'h1', text: 'Facility Access Request' },
  {
    t: 'p',
    text:
      'Complete each field in block capitals. Submit the signed form to the security desk at least two business days before the visit.',
  },
  { t: 'spacer', h: 6 },
  {
    t: 'form',
    labelWidthPt: 130,
    rows: [
      ['Full name', 'ADAEZE OKONKWO'],
      ['Organisation', 'NORTHWIND LOGISTICS'],
      ['Badge number', '4471-2290'],
      ['Date of visit', '02 SEPTEMBER 2026'],
      ['Arrival time', '08:30'],
      ['Area requested', 'YARD AND GATE'],
      ['Escort required', 'YES'],
      ['Purpose of visit', 'INSPECTION'],
    ],
  },
  {
    t: 'p',
    text:
      'I confirm that the information above is correct and that I will follow all site safety instructions.',
  },
  { t: 'p', text: 'Signature: A. Okonkwo    Date: 28 August 2026' },
];

/** Six pages that share a shape but not their numbers. */
function longReport() {
  const pages = [];
  for (let page = 1; page <= 6; page += 1) {
    pages.push([
      page === 1
        ? { t: 'h1', text: 'Monthly Terminal Report' }
        : { t: 'h2', text: `Section ${page}. Operating detail` },
      {
        t: 'p',
        text: `Movements recorded in week ${page} reached ${12_400 + page * 317}, which is ${3 + page} percent above the four-week average. The count excludes empty repositioning and any movement cancelled at the gate.`,
      },
      {
        t: 'p',
        text:
          'Dwell time remained within the target band for the whole week. Two visits exceeded four days, both because of a customs hold, and neither was counted against the terminal in the weekly scorecard.',
      },
      {
        t: 'p',
        text: `The yard crane was available for ${96 - page} percent of scheduled hours. The shortfall came from a planned cable inspection on Tuesday and is expected to clear before the next reporting period.`,
      },
    ]);
  }
  return pages;
}

export const FIXTURES = [
  {
    id: 'letter-simple',
    label: 'Letter with headings and an ordered list',
    size: 'a4',
    pages: [QUARTER_REVIEW],
  },
  {
    id: 'report-two-column',
    label: 'Two-column report with a full-width close',
    size: 'a4',
    pages: [TWO_COLUMN],
  },
  {
    id: 'invoice-ruled',
    label: 'Invoice with a ruled table',
    size: 'letter',
    pages: [INVOICE],
  },
  {
    id: 'table-borderless',
    label: 'Schedule with a whitespace table',
    size: 'letter',
    pages: [SCHEDULE],
  },
  {
    id: 'styles-inline',
    label: 'Memo with bold and italic runs',
    size: 'a4',
    pages: [STYLED_MEMO],
  },
  {
    id: 'figures',
    label: 'Page with two images and captions',
    size: 'a4',
    pages: [FIGURES],
  },
  {
    id: 'form-fields',
    label: 'Access form with label/value rows',
    size: 'letter',
    pages: [ACCESS_FORM],
  },
  {
    id: 'long-report',
    label: 'Six-page report, no images',
    size: 'a4',
    pages: longReport(),
  },
  {
    id: 'scan-basic',
    label: 'Scanned page with no text layer',
    kind: 'scan',
    size: 'a4',
    pages: [],
  },
];

export const PAGE_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792],
  legal: [612, 1008],
};
