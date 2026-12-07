/**
 * 法律术语热词表：仓库里的 asr/热词-法律术语.txt 一行一个术语，配置文件指向它。
 * sherpa-onnx 要的热词是按模型词表分好的词元，两个模型的词表写法不同，所以按各自的 tokens.txt 现分。
 */

/** 读热词表的文字：一行一个术语，空行和 # 开头的注释行跳过，重复的只留一个。 */
export function parseHotwords(text: string): string[] {
  const terms = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  return [...new Set(terms)];
}

/**
 * 把一个术语写成模型词表里的词元，空格隔开：每个字有原字用原字，没有用「▁字」。
 * 有字两种写法都不在词表里时整个术语用不上，返回 null。词表里的生僻字靠 UTF-8 字节 <0xXX> 回退，
 * 但 sherpa-onnx 读热词文件时把 <0xE8> 拆成 <、0xE8、> 三个认不出的词元（实测），所以这种术语也挂不上；
 * 模型解码时照样能用字节认出这些字，只是没有热词加分。
 */
export function tokenizeHotword(term: string, tokens: ReadonlySet<string>): string | null {
  const pieces: string[] = [];
  for (const char of term) {
    if (tokens.has(char)) pieces.push(char);
    else if (tokens.has(`▁${char}`)) pieces.push(`▁${char}`);
    else return null;
  }
  return pieces.join(' ');
}

/**
 * 按一个模型的词表把术语表写成 sherpa-onnx 的热词文件：一行一个术语的词元。
 * 词表拼不出来的术语不写，列进 skipped（启动时、打包时告诉人哪些没挂上）。
 */
export function hotwordsFile(terms: readonly string[], tokens: ReadonlySet<string>): { text: string; skipped: string[] } {
  const skipped: string[] = [];
  const lines = terms.flatMap((term) => {
    const tokenized = tokenizeHotword(term, tokens);
    if (tokenized === null) skipped.push(term);
    return tokenized === null ? [] : [tokenized];
  });
  return { text: `${lines.join('\n')}\n`, skipped };
}
