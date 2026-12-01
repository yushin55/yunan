export type Phase = "lobby" | "role" | "statement" | "event" | "rebuttal" | "deduce" | "vote" | "reveal" | "ended";
export type TimedPhase = "role" | "statement" | "event" | "rebuttal" | "deduce" | "vote";
export type SpeakingPhase = "statement" | "event" | "rebuttal" | "deduce";
export type SpeechKind = "statement" | "question" | "rebuttal" | "answer" | "opinion";
export type Viewer = "host" | "student";

export interface Role {
  id: string;
  name: string;
  intro: string;
  goal: string;
  concerns: string[];
}

export interface BriefingSource {
  id: string;
  publisher: string;
  title: string;
  date: string;
  url: string;
}

/** A short pre-game summary of real, cited reporting about the topic. */
export interface Briefing {
  asOf: string;
  /** Title on the opening shot when it should differ from the topic's short title. */
  headline?: string;
  note: string;
  scenes: { title: string; lines: string[]; sourceIds?: string[] }[];
  sources: BriefingSource[];
}

export interface Topic {
  topicId: string;
  title: string;
  shortTitle: string;
  situation: string;
  version: number;
  isHypothetical: boolean;
  roles: Role[];
  questionPrompts: string[];
  briefing: Briefing;
}

export interface EventCard {
  id: string;
  title: string;
  description: string;
}

export interface GameSettings {
  switcherCount: 1 | 2;
  phaseSeconds: Record<TimedPhase, number>;
  /** How long one person can hold the microphone on the open floor (questions, answers, rebuttals). */
  micSeconds: number;
  /** "typed": the speaker's words are written down by the speaker, nothing is recorded. Missing means "voice". */
  capture?: "voice" | "typed";
}

/** A room that is one group of a class (several groups in one lesson). */
export interface GroupInfo {
  classId: string;
  classCode: string;
  index: number;
  name: string;
}

/** Whose turn it is during the statements. `phaseEndsAt` is the deadline of this turn. */
export interface Turn {
  order: string[];
  index: number;
  uid: string;
  /** After everyone's statement comes a time when anyone can ask about them or answer ("qa"). */
  stage?: "speech" | "qa";
}

/** The one microphone in the room. `version` is the phaseVersion what is said gets recorded under. */
export interface Floor {
  uid: string;
  kind: SpeechKind;
  version: number;
  endsAt: number;
}

export interface Room {
  roomId: string;
  code: string;
  hostUid: string;
  phase: Phase;
  phaseVersion: number;
  phaseEndsAt: number | null;
  /** A section just started: its title is on every screen and nobody can talk until this time. */
  holdUntil?: number | null;
  /** Event phase: the event card is being read; questions open when everyone has read it. */
  reading?: boolean;
  paused: boolean;
  pausedRemainingMs: number | null;
  participantCount: number;
  minStudents: number;
  maxStudents: number;
  topicId: string;
  topic: Topic;
  /** Shared with everyone only from the reveal on. Before that the card is in `me.event` / `host.event`. */
  event: EventCard | null;
  turn: Turn | null;
  floor: Floor | null;
  settings: GameSettings;
  createdAt: number;
  endedAt: number | null;
  /** Real rooms: the teacher takes the class through the videos together. Practice rooms have none and go at their own pace. */
  intro?: Intro;
  /** Set when this room is one group of a class. */
  group?: GroupInfo;
  /** The last tap on the AI moderator: who added how many seconds, when. */
  bonus?: { uid: string; seconds: number; at: number } | null;
}

export type IntroStep = "waiting" | "briefing" | "rules" | "roles";
export interface Intro {
  step: IntroStep;
  /** Server time the video's 0:00 falls on; every screen plays from it. A teacher's seek moves it. */
  startedAt: number | null;
  /** When the teacher paused: the second every screen holds at. */
  pausedAt?: number | null;
  /** When the teacher (re)started this step; seeks and pauses keep it. */
  run?: number;
}

export interface Participant {
  uid: string;
  nickname: string;
  seat: number;
  joinedAt: number;
  connectedAt: number;
  /** Pressed 준비 before the videos. Missing in practice and in older rooms. */
  ready?: boolean;
  prefsDone: boolean;
  submitted: string[];
  roleId?: string;
  /** Total score: the parts in `score` added up. */
  points?: number;
  /** One point per question and per answer that reached the record; from the reveal on, the vote's points. */
  score?: Score;
  /** How many times they have spoken so far. */
  spoke?: number;
  /** Used their one tap on the AI moderator for 10 more seconds. */
  timeAdded?: boolean;
}

export interface Score {
  question: number;
  answer: number;
  /** Naming a switcher in the vote. */
  guess: number;
  /** A switcher who did not get the most votes. */
  hide: number;
}

/** A stretch of speech, written down. Each turn can have several. */
export interface TranscriptLine {
  id: string;
  uid: string;
  phase: SpeakingPhase;
  kind: SpeechKind;
  /** The phaseVersion of the turn it was said in. */
  turn: number;
  /** Order within the recording; clips can arrive out of order. */
  clip?: number | null;
  text: string;
  source: "voice" | "typed";
  at: number;
  viaTeacher?: boolean;
  editedAt?: number;
  /** Question lines: whether the words really ask something about the game. Only then do they earn the point. */
  asked?: boolean;
  askedWhy?: "not_question" | "off_topic";
  /** The teacher decided, not the check. */
  askedBy?: "teacher";
  /** The AI's one-line summary of the question. */
  gist?: string;
  /** A question that just asks one of this student's suggested questions: it earns no points. */
  hinted?: boolean;
  /** The teacher decided whether it was a suggested question, not the check. */
  hintedBy?: "teacher";
}

export interface DiscussionSummary {
  positions: { roleId: string; points: string[] }[];
  clashes: string[];
  questions: string[];
  /** One short line per person who gave a statement: what goes on their card. */
  statements?: { uid: string; text: string }[];
  source: "ai" | "local";
  revision: number;
  at: number;
}

export interface Reveal {
  switcherCount: number;
  switchers: { uid: string; roleId: string }[];
  tally: { uid: string; votes: number }[];
  topVoted: string[];
  tiedUids: string[];
  tie: boolean;
  outcome: "found" | "partial" | "missed" | "tie" | "no_votes";
  ballots: { uid: string; voted: boolean; targets: string[]; correct: number }[];
  /** What the vote earned each person. Missing on games played before scoring. */
  points?: { uid: string; guess: number; hide: number }[];
}

export interface Rounds {
  transcript: TranscriptLine[];
  summary?: DiscussionSummary;
  reveal?: Reveal;
}

/** Visible only to the student it belongs to (Firestore privatePlayers/{uid}). */
export interface Me {
  uid: string;
  preferences: { first: string; second: string } | null;
  roleId: string | null;
  isSwitcher: boolean | null;
  preferenceRank: 1 | 2 | null;
  vote: string[] | null;
  /** From the event phase: the card, or null for a role switcher (their screen shows it soaked). */
  event?: EventCard | null;
  /** When I opened the suggested questions; from then on asking one of them earns no points. */
  hintAt?: number | null;
  /** My suggested questions: written by the AI for my role, or the topic's examples without it. */
  hints?: { questions: string[]; source: "ai" | "example"; at: number } | null;
}

/** A line held back from the shared record until the teacher decides. */
export interface ModerationEntry extends TranscriptLine {
  nickname: string;
  status: "flagged" | "pending_review" | "approved" | "returned";
  category: "profanity" | "personal_attack" | "mockery" | null;
  excerpt: string | null;
  verdictSource: "rules" | "ai" | "none";
}

/** Visible only to the teacher (Firestore host/state). */
export interface HostState {
  uid: string;
  teacherGuide: { summary: string; tips: string[]; caution?: string };
  moderation: ModerationEntry[];
  /** From the event phase on. */
  event?: EventCard | null;
  /** Students who opened the suggested questions, and when. */
  hints?: Record<string, number>;
}

export interface Snapshot {
  viewer: Viewer;
  room: Room;
  participants: Participant[];
  rounds: Rounds;
  me?: Me;
  host?: HostState;
  serverNow?: number;
}

export interface TopicCatalog {
  topics: Topic[];
  config: {
    minStudents: number;
    maxStudents: number;
    switcherCounts: number[];
    defaultSwitcherCount: number;
    phaseSeconds: Record<TimedPhase, number>;
    micSeconds: number;
    phaseSecondsRange: { min: number; max: number };
    textLimits: { line: number; nickname: number };
    groups?: { min: number; max: number };
    speechPoints?: Partial<Record<SpeechKind, number>>;
    votePoints?: { guess: number; hide: number };
    bonusSeconds?: number;
  };
}

export interface ClassGroup {
  index: number;
  name: string;
  roomId: string;
  code: string;
  phase: Phase;
  count: number;
  max: number;
}

/** The teacher's view of a class: which rooms are its groups. */
export interface ClassSnapshot {
  class: { classId: string; code: string; hostUid: string; topicId: string; title: string; createdAt: number; groups: { index: number; name: string; roomId: string; code: string }[] };
  groups: ClassGroup[];
  serverNow: number;
  results?: { index: number; name: string; ok: boolean; error?: string }[];
}

/** What a student sees after typing a class code. */
export interface ClassLookup {
  classId: string;
  title: string;
  groups: { index: number; name: string; count: number; max: number; phase: Phase }[];
  joined: number | null;
}
