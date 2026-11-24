// What the app says itself, outside the page: in Korean or in English, by the
// language the system speaks to the user in. (The page has its own catalogs,
// and its own choice of language.)

export interface Words {
  cannotStart: string;
  /** The web server said nothing of use; `log` is where it writes what went wrong. */
  noServer(log: string): string;
}

const ko: Words = {
  cannotStart: 'AgentHouse를 시작하지 못했습니다',
  noServer: (log) => `웹 서버가 뜨지 않았습니다.\n기록: ${log}`,
};

const en: Words = {
  cannotStart: 'AgentHouse could not start',
  noServer: (log) => `The web server did not come up.\nLog: ${log}`,
};

/** The words for a locale as the system names it (`ko`, `ko-KR`, `en-US`): English for any but Korean. */
export const wordsFor = (locale: string): Words => (/^ko\b/i.test(locale) ? ko : en);
