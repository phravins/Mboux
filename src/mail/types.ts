export type SystemBox = 'inbox' | 'drafts' | 'sent' | 'junk' | 'trash' | 'archive';
export type SmartBox = 'vip' | 'flagged';
export type BoxId = SystemBox | SmartBox | string; // custom folders use "f:<id>"

export interface Person {
  name: string;
  email: string;
}

export type FlagColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'gray';

export interface Attachment {
  name: string;
  size: number;
  /* IMAP body part ("2", "1.3") of a received attachment, or the upload id of one being sent. */
  id?: string;
  mime?: string;
  /* Content-ID, for pictures shown inside the message. */
  cid?: string;
  inline?: boolean;
  /* For an attachment being sent: an upload ("upload") or a part of another message ("part"). */
  source?: { kind: 'upload'; id: string } | { kind: 'part'; messageId: string; part: string };
}

export interface Message {
  id: string;
  folder: SystemBox | string;
  from: Person;
  to: Person[];
  cc: Person[];
  subject: string;
  body: string;
  date: number;
  read: boolean;
  flag: FlagColor | null;
  attachments?: Attachment[];
  replied?: boolean;
  forwarded?: boolean;
  prevFolder?: string;
  /* For sent mail: what the server did with it ("Delivered", "Sent", or why it wasn't sent). */
  delivery?: string;
  /* The designed (HTML) version of the message, shown full width like a web page. */
  html?: string;
  /* Remind Me: when the message comes back to the top of the Inbox, unread. */
  remindAt?: number;
  /* The connected mail account this message belongs to (absent in demo mode). */
  accountId?: string;
  bcc?: Person[];
  /* Internet headers, for threading replies. */
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  /* False while only the preview has been downloaded; the full body loads when the message is opened. */
  bodyLoaded?: boolean;
  /* For a message being sent: the message it answers or forwards, so the server can thread it and mark the original. */
  replyOf?: { id: string; kind: 'reply' | 'forward' };
}

export interface Folder {
  id: string; // "f:xxx"
  name: string;
  /* The connected account the folder lives in, and its path on that server. */
  accountId?: string;
  path?: string;
}

export type Provider = 'google' | 'microsoft' | 'icloud' | 'yahoo' | 'other';
export type AccountStatus = 'connecting' | 'syncing' | 'online' | 'error' | 'reauth';

/* A connected mailbox, as the app sees it (never includes passwords or tokens). */
export interface AccountSummary {
  id: string;
  email: string;
  name: string;
  provider: Provider;
  status: AccountStatus;
  error?: string;
  color: string;
}

export interface Settings {
  theme: 'light' | 'dark' | 'auto';
  signature: string;
  undoSeconds: number;
  preview: 0 | 1 | 2;
  showCc: boolean;
  markReadDelay: 'immediate' | 'never';
  autoReply: boolean;
  autoReplyText: string;
  layout: 'columns' | 'list';
  showAvatars: boolean;
  categories: boolean;
  showCleanup: boolean;
  deleteTo: 'trash' | 'archive';
  binDays: 0 | 7 | 30;
  junkDays: 0 | 7 | 30;
  loadRemote: boolean;
  protectActivity: boolean;
  replyQuote: boolean;
  defaultFrom: string;
  summaries: boolean;
  smartReplies: boolean;
}

export type SortKey = 'date' | 'from' | 'subject';
export interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export interface Alias {
  id: string;
  address: string;
  label: string;
  color: string;
  enabled: boolean;
}

export interface HiddenAddress {
  id: string;
  address: string;
  label: string;
  note: string;
  active: boolean;
  created: number;
}

export interface Rule {
  id: string;
  field: 'from' | 'subject' | 'to';
  contains: string;
  action: 'move' | 'read' | 'flag' | 'trash';
  folder?: string;
}

export type Plan = 'free' | '50' | '200' | '2000' | '6000';

export interface Contact {
  email: string;
  first: string;
  last: string;
  type: 'Home' | 'Work' | 'Other';
}

export interface Profile {
  firstName: string;
  lastName: string;
  photo: string | null;
  birthday: string;
  country: string;
  language: string;
  phone: string;
  twoFactor: boolean;
  plan: Plan;
  aliases: Alias[];
  hidden: HiddenAddress[];
  domain: { name: string; verified: boolean; addresses: string[] } | null;
  forwarding: { enabled: boolean; to: string; keepCopy: boolean };
  blocked: string[];
  rules: Rule[];
  memberSince: number;
  contacts: Contact[];
  recentSearches: string[];
}

export interface MailState {
  messages: Message[];
  folders: Folder[];
  vips: string[];
  settings: Settings;
  profile: Profile;
  /* Connected mail accounts (empty in demo mode). */
  accounts?: AccountSummary[];
}
