import type { MailState, Message, Person, Profile, Settings } from './types';

const H = 3600_000;
const D = 24 * H;

const P = (name: string, email: string): Person => ({ name, email });

const people = {
  maya: P('Maya Lindqvist', 'maya.lindqvist@northpeak.example'),
  team: P('Northpeak Travel', 'trips@northpeak.example'),
  omar: P('Omar Haddad', 'omar.h@studio-eleven.example'),
  priya: P('Priya Raman', 'priya@raman-design.example'),
  bank: P('Harbour Bank', 'alerts@harbourbank.example'),
  leo: P('Leo Martins', 'leo.martins@fastmail.example'),
  news: P('The Morning Brief', 'hello@morningbrief.example'),
  shop: P('Fernwood Goods', 'orders@fernwood.example'),
  grace: P('Grace Okafor', 'grace.okafor@lumen.example'),
  dev: P('Code Garden', 'noreply@codegarden.example'),
  mum: P('Mum', 'helen.parker@homemail.example'),
  club: P('Riverside Book Club', 'club@riversidereads.example'),
  ana: P('Ana Sousa', 'ana.sousa@lumen.example'),
  gym: P('Pulse Fitness', 'members@pulsefit.example'),
  spam1: P('Prize Centre', 'winner@claim-now.example'),
  spam2: P('Account Team', 'verify@secure-login.example'),
  sam: P('Sam Whitfield', 'sam.w@quickmail.example'),
};

export function defaultSettings(): Settings {
  return {
    theme: 'auto',
    signature: '',
    undoSeconds: 10,
    preview: 2,
    showCc: true,
    markReadDelay: 'immediate',
    autoReply: false,
    autoReplyText: "I'm away at the moment and will reply when I'm back.",
    layout: 'columns',
    showAvatars: true,
    categories: false,
    showCleanup: true,
    deleteTo: 'trash',
    binDays: 30,
    junkDays: 30,
    loadRemote: true,
    protectActivity: true,
    replyQuote: true,
    defaultFrom: '',
    summaries: true,
    smartReplies: true,
  };
}

export function seedState(me: Person): MailState {
  const now = Date.now();
  let n = 0;
  const m = (partial: Omit<Message, 'id' | 'to' | 'cc' | 'read' | 'flag'> & Partial<Message>): Message => ({
    id: `seed-${++n}`,
    to: [me],
    cc: [],
    read: false,
    flag: null,
    ...partial,
  });

  const messages: Message[] = [
    m({
      folder: 'inbox',
      from: people.maya,
      subject: 'Lisbon offsite – final agenda',
      date: now - 0.4 * H,
      body: `Hi ${me.name.split(' ')[0]},\n\nThe agenda for the Lisbon offsite is now final. We arrive Tuesday afternoon, workshops run Wednesday and Thursday, and Friday morning is free before the flights home.\n\nA few things to sort before then:\n• Send me your dietary needs by Friday\n• Bring a laptop charger with a European plug\n• Have a think about one thing you'd like the team to change next quarter\n\nI'll share the hotel details in a separate email.\n\nSpeak soon,\nMaya`,
      cc: [people.grace],
      attachments: [{ name: 'Offsite-Agenda.pdf', size: 248_000 }],
    }),
    m({
      folder: 'inbox',
      from: people.omar,
      subject: 'Re: Logo concepts round two',
      date: now - 1.6 * H,
      body: `Thanks for the notes. I've reworked concepts B and D with the softer corners and a warmer blue, and dropped the gradient version entirely.\n\nI've attached the updated boards. If you like where this is going I can have final files ready on Monday.\n\nCheers,\nOmar`,
      attachments: [
        { name: 'Concept-B-v2.png', size: 1_420_000 },
        { name: 'Concept-D-v2.png', size: 1_310_000 },
      ],
      flag: 'orange',
    }),
    m({
      folder: 'inbox',
      from: people.bank,
      subject: 'Your monthly statement is ready',
      date: now - 3.2 * H,
      read: true,
      body: `Your statement for last month is now available to view in online banking.\n\nFor your security we never include account details in email. Sign in to your account directly to view your statement.\n\nHarbour Bank`,
    }),
    m({
      folder: 'inbox',
      from: people.priya,
      subject: 'Coffee next week?',
      date: now - 5 * H,
      body: `Hey!\n\nIt's been far too long. Are you free for a coffee next week? Tuesday or Thursday morning works best for me, and I'm happy to come to you.\n\nPriya`,
    }),
    m({
      folder: 'inbox',
      from: people.news,
      subject: 'Five things to know today',
      date: now - 9 * H,
      read: true,
      body: `Good morning.\n\n1. Markets opened steady after a busy week.\n2. A new rail link between two northern cities opens next month.\n3. Scientists have mapped a deep-sea reef in surprising detail.\n4. A small museum has found a lost sketchbook in its archives.\n5. The weekend looks bright and mild in most places.\n\nHave a great day,\nThe Morning Brief`,
    }),
    m({
      folder: 'inbox',
      from: people.shop,
      subject: 'Your order has shipped',
      date: now - 1 * D - 2 * H,
      read: true,
      body: `Good news – your order #48213 is on its way.\n\n1 × Linen throw, sage\n1 × Ceramic mug set\n\nExpected delivery: 2–3 working days.\n\nThanks for shopping with Fernwood Goods.`,
    }),
    m({
      folder: 'inbox',
      from: people.leo,
      subject: 'Photos from Saturday',
      date: now - 1 * D - 6 * H,
      body: `Here are the photos from Saturday's hike. The one by the waterfall came out really well!\n\nLet me know if you want the full-size versions.\n\nLeo`,
      attachments: [{ name: 'Hike-photos.zip', size: 24_800_000 }],
    }),
    m({
      folder: 'inbox',
      from: people.grace,
      subject: 'Q3 report draft for review',
      date: now - 2 * D - 1 * H,
      read: true,
      flag: 'red',
      body: `Hi,\n\nI've put together the first draft of the Q3 report. Could you check the numbers in section 2 and the chart on page 6 before Wednesday?\n\nThe draft is attached. Comments in the margin are fine.\n\nThanks,\nGrace`,
      attachments: [{ name: 'Q3-Report-draft.docx', size: 512_000 }],
    }),
    m({
      folder: 'inbox',
      from: people.dev,
      subject: 'Weekly summary: 3 pull requests merged',
      date: now - 2 * D - 7 * H,
      read: true,
      body: `Here's what happened in your projects this week:\n\n• 3 pull requests merged\n• 2 issues closed\n• 1 new contributor\n\nKeep growing!\nCode Garden`,
    }),
    m({
      folder: 'inbox',
      from: people.mum,
      subject: 'Sunday lunch',
      date: now - 3 * D - 3 * H,
      read: true,
      body: `Hello love,\n\nAre you still coming for lunch on Sunday? I'm making the lemon chicken. Bring a jumper, the garden gets chilly in the afternoon.\n\nLove, Mum x`,
    }),
    m({
      folder: 'inbox',
      from: people.club,
      subject: 'This month we are reading…',
      date: now - 4 * D,
      read: true,
      body: `Hello readers,\n\nThis month we're reading a quiet novel about a lighthouse keeper and a stubborn seagull. We'll meet on the last Thursday at 7 pm in the usual room.\n\nSee you there,\nRiverside Book Club`,
    }),
    m({
      folder: 'inbox',
      from: people.ana,
      subject: 'Handover notes',
      date: now - 6 * D,
      read: true,
      body: `Hi,\n\nBefore I head off on leave, here are my handover notes. The client call on the 14th is the most important thing – everything else can wait until I'm back.\n\nThanks for covering!\nAna`,
    }),
    m({
      folder: 'inbox',
      from: people.gym,
      subject: 'New classes this season',
      date: now - 9 * D,
      read: true,
      body: `We've added sunrise yoga, a lunchtime spin class and family swim sessions at the weekend.\n\nBook in the app or at the front desk.\n\nPulse Fitness`,
    }),
    m({
      folder: 'inbox',
      from: people.team,
      subject: 'Your trip is coming up',
      date: now - 14 * D,
      read: true,
      body: `Your trip to Lisbon is three weeks away. Check-in opens 24 hours before departure.\n\nSafe travels,\nNorthpeak Travel`,
    }),
    m({
      folder: 'inbox',
      from: people.sam,
      subject: 'Borrowed tent',
      date: now - 21 * D,
      read: true,
      body: `Thanks again for the tent. I'll drop it back next weekend – it survived the rain beautifully.\n\nSam`,
    }),

    // Sent
    m({
      folder: 'sent',
      from: me,
      to: [people.omar],
      subject: 'Logo concepts round two',
      date: now - 1 * D - 3 * H,
      read: true,
      body: `Hi Omar,\n\nThanks for the first round. I like the direction of B and D the most. Could we try softer corners and a slightly warmer blue?\n\nThanks!`,
    }),
    m({
      folder: 'sent',
      from: me,
      to: [people.mum],
      subject: 'Re: Sunday lunch',
      date: now - 3 * D - 1 * H,
      read: true,
      body: `Yes, I'll be there around 12. Can't wait for the lemon chicken!\n\nx`,
    }),
    m({
      folder: 'sent',
      from: me,
      to: [people.grace, people.ana],
      subject: 'Meeting notes – planning session',
      date: now - 8 * D,
      read: true,
      body: `Hi both,\n\nNotes from today's planning session are below.\n\n• Launch moves to the second week of next month\n• Grace owns the report\n• Ana to brief the client before leave\n\nThanks!`,
    }),

    // Drafts
    m({
      folder: 'drafts',
      from: me,
      to: [people.priya],
      subject: 'Re: Coffee next week?',
      date: now - 2 * H,
      read: true,
      body: `Thursday works for me! How about the little place by the`,
    }),

    // Archive
    m({
      folder: 'archive',
      from: people.team,
      subject: 'Booking confirmed',
      date: now - 30 * D,
      read: true,
      body: `Your booking is confirmed. Reference: NP-77214.\n\nNorthpeak Travel`,
    }),
    m({
      folder: 'archive',
      from: people.leo,
      subject: 'Concert tickets',
      date: now - 45 * D,
      read: true,
      body: `Got the tickets! Row F, right in the middle.`,
    }),

    // Junk
    m({
      folder: 'junk',
      from: people.spam1,
      subject: 'You have WON a prize!!! Claim now',
      date: now - 7 * H,
      body: `Congratulations! You have been selected. Click the link to claim your prize before midnight.`,
    }),
    m({
      folder: 'junk',
      from: people.spam2,
      subject: 'Urgent: verify your account',
      date: now - 2 * D,
      body: `We noticed unusual activity. Verify your account immediately or it will be suspended.`,
    }),

    // Custom folder
    m({
      folder: 'f:receipts',
      from: people.shop,
      subject: 'Receipt for order #47950',
      date: now - 40 * D,
      read: true,
      body: `Thanks for your order. Total paid: £42.00.`,
    }),
    m({
      folder: 'f:receipts',
      from: people.gym,
      subject: 'Membership receipt',
      date: now - 33 * D,
      read: true,
      body: `Your monthly membership payment has been received. Thank you!`,
    }),
    m({
      folder: 'f:travel',
      from: people.team,
      subject: 'Lisbon: hotel details',
      date: now - 12 * D,
      read: true,
      body: `Your hotel is on a quiet street near the river. Check-in from 3 pm.`,
    }),
  ];

  return {
    messages,
    folders: [
      { id: 'f:receipts', name: 'Receipts' },
      { id: 'f:travel', name: 'Travel' },
    ],
    vips: [people.mum.email, people.maya.email],
    profile: defaultProfile(me),
    settings: defaultSettings(),
  };
}

/* Incoming mail that arrives while the app is open, so the inbox feels alive. */
export const INCOMING: { from: Person; subject: string; body: string }[] = [
  {
    from: people.priya,
    subject: 'Found a new café',
    body: 'If we do Thursday, there is a lovely new café near the station. Their cinnamon buns are unreal.',
  },
  {
    from: people.dev,
    subject: 'Build passed',
    body: 'Good news: the latest build of your project passed all checks.',
  },
  {
    from: people.club,
    subject: 'Reminder: meeting this Thursday',
    body: 'Just a reminder that we meet this Thursday at 7 pm. Bring a friend!',
  },
];

export const KNOWN_PEOPLE: Person[] = Object.values(people).filter((p) => !p.email.includes('claim') && !p.email.includes('secure-login'));

/* A new account's profile, like a fresh cloud mail account: free plan, no extra addresses yet. */
export function defaultProfile(me: Person): Profile {
  const parts = (me.name || '').trim().split(/\s+/);
  return {
    firstName: parts[0] || '',
    lastName: parts.slice(1).join(' '),
    photo: null,
    birthday: '',
    country: 'United Kingdom',
    language: 'English (UK)',
    phone: '',
    twoFactor: true,
    plan: 'free',
    aliases: [],
    hidden: [],
    domain: null,
    forwarding: { enabled: false, to: '', keepCopy: true },
    blocked: [],
    rules: [],
    memberSince: Date.now(),
    contacts: [],
    recentSearches: [],
  };
}
