/**
 * 极简的公式写法 → HTML（不装 LaTeX）。支持：\frac{a}{b}、\sqrt{x}、x^2、x^{n+1}、a_1、a_{ij}、{ } 分组、
 * 希腊字母与常用符号（\alpha \sigma \mu \pi \Delta \Sigma \cdot \times \approx \le \ge \ne \to \infty \pm \sum \int ……），
 * [[ ]] 高亮。单个拉丁字母排成斜体，数字和中文照常。
 */

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Omega: "Ω",
  cdot: "·", times: "×", div: "÷", pm: "±", approx: "≈", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", to: "→", rightarrow: "→", Rightarrow: "⇒",
  leftarrow: "←", infty: "∞", sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇", propto: "∝", sim: "∼", ldots: "…", cdots: "⋯", circ: "°", degree: "°",
  quad: " ", ",": " ", ";": " ", "%": "%", "{": "{", "}": "}",
};

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

class Parser {
  i = 0;
  constructor(private s: string) {}

  /** 读到 stop 为止（不含） */
  seq(stop?: string): string {
    let out = "";
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (stop && c === stop) break;
      if (this.s.startsWith("[[", this.i)) {
        this.i += 2;
        const end = this.s.indexOf("]]", this.i);
        const inner = new Parser(this.s.slice(this.i, end < 0 ? undefined : end)).seq();
        this.i = end < 0 ? this.s.length : end + 2;
        out += `<span class="tx-hl">${inner}</span>`;
        continue;
      }
      out += this.atom(true);
    }
    return out;
  }

  /** 一个原子：分组、命令、上下标后面跟的那一个 */
  atom(scripts: boolean): string {
    const c = this.s[this.i]!;
    let base: string;
    if (c === "{") {
      this.i += 1;
      base = this.seq("}");
      this.i += 1;
    } else if (c === "\\") {
      base = this.command();
    } else if (c === "^" || c === "_") {
      base = "";
    } else {
      this.i += 1;
      base = /[a-zA-Z]/.test(c) ? `<i>${c}</i>` : c === " " ? " " : escHtml(c);
    }
    if (!scripts) return base;
    while (this.s[this.i] === "^" || this.s[this.i] === "_") {
      const tag = this.s[this.i] === "^" ? "sup" : "sub";
      this.i += 1;
      base += `<${tag}>${this.i < this.s.length ? this.atom(false) : ""}</${tag}>`;
    }
    return base;
  }

  command(): string {
    this.i += 1;
    const m = /^([a-zA-Z]+|.)/.exec(this.s.slice(this.i));
    const name = m?.[1] ?? "";
    this.i += name.length;
    const arg = () => {
      while (this.s[this.i] === " ") this.i += 1;
      return this.i < this.s.length ? this.atom(false) : "";
    };
    if (name === "frac") {
      const a = arg();
      const b = arg();
      return `<span class="tx-frac"><span class="tx-num">${a}</span><span class="tx-den">${b}</span></span>`;
    }
    if (name === "sqrt") return `<span class="tx-sqrt"><span class="tx-rad">√</span><span class="tx-under">${arg()}</span></span>`;
    if (name === "text" || name === "mathrm") return `<span class="tx-text">${arg().replace(/<\/?i>/g, "")}</span>`;
    if (name === "bar" || name === "overline") return `<span class="tx-bar">${arg()}</span>`;
    if (name === "hat") return `<span class="tx-hat">${arg()}</span>`;
    const sym = SYMBOLS[name];
    if (sym) return name === "sum" || name === "int" || name === "prod" ? `<span class="tx-big">${sym}</span>` : sym;
    return escHtml(`\\${name}`);
  }
}

export function texToHtml(tex: string): string {
  return new Parser(tex).seq();
}

/** 公式的样式（放进页面） */
export const TEX_CSS = `
.tx{font-family:"STIX Two Math","STIX Two Text","Times New Roman","Songti SC",serif;white-space:nowrap}
.tx i{font-style:italic}
.tx sup,.tx sub{font-size:.62em;line-height:0}
.tx sup{vertical-align:.95em}.tx sub{vertical-align:-.35em}
.tx-frac{display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 .12em;font-size:.86em}
.tx-num{padding:0 .15em .06em;border-bottom:.06em solid currentColor}.tx-den{padding:.06em .15em 0}
.tx-sqrt{display:inline-flex;align-items:flex-start}.tx-rad{font-size:1.1em;margin-right:.02em}.tx-under{border-top:.06em solid currentColor;padding:0 .1em;margin-top:.12em}
.tx-big{font-size:1.35em;vertical-align:-.12em;margin:0 .06em}
.tx-text{font-family:var(--font);font-style:normal;font-size:.8em}
.tx-bar{border-top:.06em solid currentColor}
.tx-hl{color:var(--main)}`;
