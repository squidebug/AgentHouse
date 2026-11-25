// What the app says itself, outside the page: in Korean or in English, by the
// language the system speaks to the user in. (The page has its own catalogs,
// and its own choice of language.)

export interface Words {
  cannotStart: string;
  /** The web server said nothing of use; `log` is where it writes what went wrong. */
  noServer(log: string): string;
  // The tray's menu.
  open: string;
  endAll: string;
  quit: string;
  cancel: string;
  /** Said once, the first time the window is closed and the app stays. */
  stillHere: string;
  /** In the tray's tooltip and on the taskbar: how many sessions wait for the user. */
  waiting(count: number): string;
  /** Before quitting while sessions run. */
  quitLeaves(count: number): string;
  /** Before ending them all; `null` when nothing tells how many run. */
  endAllAsk(count: number | null): string;
}

const ko: Words = {
  cannotStart: 'AgentHouse를 시작하지 못했습니다',
  noServer: (log) => `웹 서버가 뜨지 않았습니다.\n기록: ${log}`,
  open: '열기',
  endAll: '모두 끝내기',
  quit: '종료',
  cancel: '취소',
  stillHere: '트레이에서 계속 실행됩니다',
  waiting: (count) => `${count}개 대기`,
  quitLeaves: (count) => `세션 ${count}개는 계속 실행됩니다. 다시 열면 그대로 있습니다.`,
  endAllAsk: (count) => (count === null ? '실행 중인 세션이 있으면 모두 끝내고 AgentHouse를 종료합니다.' : `실행 중인 세션 ${count}개를 모두 끝내고 AgentHouse를 종료합니다.`),
};

const en: Words = {
  cannotStart: 'AgentHouse could not start',
  noServer: (log) => `The web server did not come up.\nLog: ${log}`,
  open: 'Open',
  endAll: 'End everything',
  quit: 'Quit',
  cancel: 'Cancel',
  stillHere: 'Still running in the tray',
  waiting: (count) => `${count} waiting`,
  quitLeaves: (count) => (count === 1 ? '1 session keeps running. It is there when AgentHouse is opened again.' : `${count} sessions keep running. They are there when AgentHouse is opened again.`),
  endAllAsk: (count) => (count === null ? 'This ends every session that is running and quits AgentHouse.' : `This ends ${count} running ${count === 1 ? 'session' : 'sessions'} and quits AgentHouse.`),
};

/** The words for a locale as the system names it (`ko`, `ko-KR`, `en-US`): English for any but Korean. */
export const wordsFor = (locale: string): Words => (/^ko\b/i.test(locale) ? ko : en);
