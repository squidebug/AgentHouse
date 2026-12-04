// The characters sessions and sub-agents are told apart by: the twelve animals
// of the zodiac, each a face of sixteen by sixteen dots drawn here by hand, and
// what its eyes do in each mood. Which one a session has is a number the web
// server gives it (`SessionInfo.face`): the animal is that number round the
// twelve, and each further round is the same twelve in other colors. Free of React.
import { isAgentBusy, isAsking, type AgentInfo, type SessionInfo, type SessionStatus } from '@agenthouse/protocol';

/**
 * An animal: its colors by letter, and sixteen rows of sixteen dots. `B` is its body, `D` a darker
 * part of it, `L` a light one (a muzzle), `F` a face of another tone, `H` horn, `P` pink, `K` a
 * beak, `R` red, `W` white, `N` ink, `.` nothing. The eyes are not in the drawing: a mood puts them
 * on, at the same place for all (columns 5 and 10, rows 8 and 9).
 */
interface Animal {
  id: string;
  colors: Record<string, string>;
  rows: string[];
}

export const ANIMALS: Animal[] = [
  {
    id: 'rat',
    colors: { B: '#9aa1ad', L: '#d9dde4', P: '#f0a3b5', W: '#ffffff' },
    rows: [
      '................', '.BBB........BBB.', 'BBPBB......BBPBB', 'BPPPB......BPPPB', 'BBPBBBBBBBBBBPBB', '.BBBBBBBBBBBBBB.', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBLLLLBBBB..', '..BBBLLPPLLBBB..', '...BBLLWWLLBB...', '....BBBBBBBB....', '................', '................',
    ],
  },
  {
    id: 'ox',
    colors: { B: '#7a5340', L: '#e7c9a8', H: '#f1e6cf' },
    rows: [
      '................', '.H............H.', '.HH..........HH.', '..HHBBBBBBBBHH..', '...BBBBBBBBBB...', 'BBBBBBBBBBBBBBBB', '.BBBBBBBBBBBBBB.', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBLLLLLLLLBB..', '..BLLNLLLLNLLB..', '..BLLLLLLLLLLB..', '...BLLLLLLLLB...', '................', '................',
    ],
  },
  {
    id: 'tiger',
    colors: { B: '#f28c28', D: '#5a3310', L: '#fff3e0' },
    rows: [
      '................', '..BB........BB..', '.BLLB......BLLB.', '.BBBBBBBBBBBBBB.', '..BBBBBDDBBBBB..', '..BBBDBDDBDBBB..', '..BBBBBBBBBBBB..', '..DDBBBBBBBBDD..',
      '..BBBBBBBBBBBB..', '..DDBBBBBBBBDD..', '..BBBLLLLLLBBB..', '..BBLLLNNLLLBB..', '...BLLLLLLLLB...', '....BBBBBBBB....', '................', '................',
    ],
  },
  {
    id: 'rabbit',
    colors: { B: '#c9b6f2', L: '#f3ecff', P: '#f29ab5' },
    rows: [
      '...BB......BB...', '..BPPB....BPPB..', '..BPPB....BPPB..', '..BPPB....BPPB..', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBLLLLBBBB..', '..BBBLLPPLLBBB..', '...BBLLLLLLBB...', '....BBBBBBBB....', '................', '................',
    ],
  },
  {
    id: 'dragon',
    colors: { B: '#4fae52', D: '#2f7a3a', L: '#c9efb0', H: '#f1e6cf' },
    rows: [
      '..H..........H..', '..HH........HH..', '...HH......HH...', '....BBBBBBBB....', '...BBBBBBBBBB...', 'DDBBBBBBBBBBBBDD', '.DBBBBBBBBBBBBD.', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BLLLLLLLLLLB..', 'H.BLLNLLLLNLLB.H', '.HBLLLLLLLLLLBH.', '...BBBBBBBBBB...', '................', '................',
    ],
  },
  {
    id: 'snake',
    colors: { B: '#2aa6a0', D: '#17706c', L: '#c8f0e4', R: '#e0483e' },
    rows: [
      '................', '................', '................', '....BBBBBBBB....', '...BBDDBBDDBB...', '..BBBBDDDDBBBB..', '..BBDBBDDBBDBB..', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBNBBNBBBB..', '..BBLLLLLLLLBB..', '...BLLLLLLLLB...', '....BBBBBBBB....', '.......RR.......', '......R..R......',
    ],
  },
  {
    id: 'horse',
    colors: { B: '#b4533a', D: '#5a2d22', L: '#edc9a6', W: '#fff6ea' },
    rows: [
      '................', '...B........B...', '..BBB.DDDD.BBB..', '..BBBDDDDDDBBB..', '...BBBDDDDBBB...', '..BBBBDWWDBBBB..', '..BBBBBWWBBBBB..', '..BBBBBWWBBBBB..',
      '..BBBBBWWBBBBB..', '..BBBBBWWBBBBB..', '..BBBLLLLLLBBB..', '..BBLLNLLNLLBB..', '..BBLLLLLLLLBB..', '...BBLLLLLLBB...', '....BBBBBBBB....', '................',
    ],
  },
  {
    id: 'sheep',
    colors: { B: '#e3d8bf', F: '#c9a27e', H: '#8a6a4f' },
    rows: [
      '................', '...BB.BBBB.BB...', '..BBBBBBBBBBBB..', '.BBBBBBBBBBBBBB.', '.HHBBBBBBBBBBHH.', 'HHBBBFFFFFFBBBHH', 'HBHBFFFFFFFFBHBH', '.HHBFFFFFFFFBHH.',
      '..BBFFFFFFFFBB..', '..BBFFFFFFFFBB..', '..BBFFFFFFFFBB..', '...BFFFNNFFFB...', '...BBFFFFFFBB...', '....BBBBBBBB....', '................', '................',
    ],
  },
  {
    id: 'monkey',
    colors: { B: '#9a6a3f', F: '#f0c9a0' },
    rows: [
      '................', '................', '................', '....BBBBBBBB....', '...BBBBBBBBBB...', '..BBBBBBBBBBBB..', 'BBBBFFFBBFFFBBBB', 'BFBFFFFFFFFFFBFB',
      'BFBFFFFFFFFFFBFB', 'BBBFFFFFFFFFFBBB', '..BBFFFFFFFFBB..', '..BBFFFNNFFFBB..', '...BBFFFFFFBB...', '....BBBBBBBB....', '................', '................',
    ],
  },
  {
    id: 'rooster',
    colors: { B: '#f2c230', K: '#f08a24', R: '#e0483e' },
    rows: [
      '......RR.RR.....', '.....RRRRRRR....', '......RRRRR.....', '....BBBBBBBB....', '...BBBBBBBBBB...', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBBKKBBBBB..', '..BBBBKKKKBBBB..', '...BBBBKKBBBB...', '....BBBRRBBB....', '.......RR.......', '................',
    ],
  },
  {
    id: 'dog',
    colors: { B: '#d39b5c', D: '#9a6337', L: '#fbeedb', P: '#f0889c' },
    rows: [
      '................', '................', '................', '....BBBBBBBB....', '.DDBBBBBBBBBBDD.', 'DDDBBBBBBBBBBDDD', 'DDDBBBBBBBBBBDDD', 'DDBBBBBBBBBBBBDD',
      'DDBBBBBBBBBBBBDD', '.DBBBBBBBBBBBBD.', '..BBBLLLLLLBBB..', '..BBLLLNNLLLBB..', '...BLLLPPLLLB...', '....BBBPPBBB....', '................', '................',
    ],
  },
  {
    id: 'pig',
    colors: { B: '#f29ab5', D: '#e2749a' },
    rows: [
      '................', '................', '.BB..........BB.', '.BDB.BBBBBB.BDB.', '.BBBBBBBBBBBBBB.', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..',
      '..BBBBBBBBBBBB..', '..BBBBBBBBBBBB..', '..BBBDDDDDDBBB..', '..BBDDNDDNDDBB..', '...BBDDDDDDBB...', '....BBBBBBBB....', '................', '................',
    ],
  },
];

/** The dots a face is drawn on, each way. */
export const SIDE = 16;
/** What is drawn in ink, whatever the mode: the eyes and a nose lie on the body, not on the page. */
export const INK = '#23262d';
/** A drop of sweat, the same in either mode: like a character's colors, it says nothing of the status. */
export const SWEAT = '#5fb8f0';

// How far round the color wheel the body's colors go in each round after the first, in degrees.
const TURNS = [0, 180, 90, 270, 45, 225, 135, 315];
// A body's color in a later round is at least this strong: a grey turned round the wheel is the same grey.
const MIN_STRENGTH = 0.45;

/** `#rrggbb` turned round the color wheel by so many degrees, and made as strong as a later round's color is. */
export function turned(hex: string, degrees: number): string {
  if (!degrees) return hex;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const light = (most + least) / 2;
  const spread = most - least;
  const strength = Math.max(MIN_STRENGTH, spread === 0 ? 0 : spread / (1 - Math.abs(2 * light - 1)));
  const hue = (spread === 0 ? 0 : most === r ? ((g - b) / spread) % 6 : most === g ? (b - r) / spread + 2 : (r - g) / spread + 4) * 60;
  const to = (((hue + degrees) % 360) + 360) % 360;
  const chroma = (1 - Math.abs(2 * light - 1)) * strength;
  const second = chroma * (1 - Math.abs(((to / 60) % 2) - 1));
  const [r1, g1, b1] = (to < 60 ? [chroma, second, 0] : to < 120 ? [second, chroma, 0] : to < 180 ? [0, chroma, second] : to < 240 ? [0, second, chroma] : to < 300 ? [second, 0, chroma] : [chroma, 0, second]) as [number, number, number];
  const part = (value: number) => Math.round((value + light - chroma / 2) * 255).toString(16).padStart(2, '0');
  return `#${part(r1)}${part(g1)}${part(b1)}`;
}

/** A stretch of dots of one color in a row. */
export interface Dots {
  x: number;
  y: number;
  width: number;
  fill: string;
}

const drawn = new Map<number, Dots[]>();

/**
 * The drawing of a face: the animal its number comes to round the twelve, in the colors of its
 * round. Only the body and its darker part change color: a muzzle, a horn and a comb stay as they are.
 */
export function drawing(face: number): Dots[] {
  const known = drawn.get(face);
  if (known) return known;
  const animal = ANIMALS[face % ANIMALS.length]!;
  const degrees = TURNS[Math.floor(face / ANIMALS.length) % TURNS.length]!;
  const color = (dot: string) => (dot === 'N' ? INK : dot === 'B' || dot === 'D' ? turned(animal.colors[dot]!, degrees) : animal.colors[dot]!);
  const dots: Dots[] = [];
  animal.rows.forEach((row, y) => {
    for (let x = 0; x < SIDE; ) {
      const dot = row[x]!;
      let end = x + 1;
      while (end < SIDE && row[end] === dot) end += 1;
      if (dot !== '.') dots.push({ x, y, width: end - x, fill: color(dot) });
      x = end;
    }
  });
  drawn.set(face, dots);
  return dots;
}

/**
 * What a character is doing: at work (it hops), resting (asleep), waiting for the user (it holds up
 * a mark), stopped by an error, done, awake with nothing known of it, or away (its session ended).
 */
export type Mood = 'working' | 'idle' | 'asking' | 'failed' | 'done' | 'awake' | 'away';

type Eye = readonly (readonly [x: number, y: number])[];
const OPEN: Eye = [[5, 8], [5, 9]];
const SHUT: Eye = [[4, 9], [5, 9], [6, 9]];
const GLAD: Eye = [[4, 9], [5, 8], [6, 9]];
const CROSS: Eye = [[4, 7], [6, 7], [5, 8], [4, 9], [6, 9]];
/** The left eye of each mood, dot by dot; the right one is the same, `EYE_APART` columns on. */
export const EYES: Record<Mood, Eye> = { working: OPEN, asking: OPEN, awake: OPEN, idle: SHUT, away: SHUT, done: GLAD, failed: CROSS };
export const EYE_APART = 5;

/** The mood of a session's character, from its status. */
export function sessionMood(status: Pick<SessionStatus, 'value' | 'error'>): Mood {
  if (status.value === 'exited') return 'away';
  if (status.error) return 'failed';
  if (isAsking(status.value)) return 'asking';
  return status.value === 'working' ? 'working' : status.value === 'idle' ? 'idle' : 'awake';
}

/** The mood of a sub-agent's character. */
export function agentMood(agent: Pick<AgentInfo, 'state' | 'asking'>): Mood {
  return agent.asking ? 'asking' : isAgentBusy(agent) ? 'working' : 'done';
}

/**
 * The face of a session's sub-agent: the animals after its session's own, one on for each agent in
 * the order they started, round the twelve in the colors of the session's round.
 */
export function agentFace(sessionFace: number, index: number): number {
  const kinds = ANIMALS.length;
  return Math.floor(sessionFace / kinds) * kinds + ((sessionFace + 1 + index) % kinds);
}

/** The face of a session, and of one of its sub-agents. A session the server gave no number yet has the first. */
export const sessionFace = (session: Pick<SessionInfo, 'face'>): number => session.face ?? 0;
export const faceOfAgent = (session: Pick<SessionInfo, 'face' | 'agents'>, agentId: string): number =>
  agentFace(sessionFace(session), Math.max(0, session.agents.findIndex((agent) => agent.id === agentId)));
