import { useState } from 'react';
import { pick5 } from '../../i18n/locale5.ts';
import type { RLang } from '../report/reportText.ts';
import { appendDomLine, appendDomTemplate, buildDomLine, DOM_NEEDS_VALUE, hasDomBlock, type DomBuilderAction, type DomWhen } from './domYaml.ts';
import './DomStepsHelper.css';

const T = {
  title: ['DOM 步驟(網頁的隱藏按鈕 / 元件檢查)', 'DOM steps (hidden buttons / element checks)', 'DOM 步骤(网页的隐藏按钮 / 元件检查)', 'DOM ステップ(非表示ボタン / 要素チェック)', 'DOM 단계(숨겨진 버튼 / 요소 검사)'],
  hint: [
    '直接用選擇器操作網頁元件,畫面上看不到的隱藏按鈕也可以。由執行端照寫的做(不經 AI,每次結果一樣),報告會逐項列出並據以判定。建議請開發在元件加上 data-testid,選擇器寫 testid=名稱。',
    'Act on page elements by selector, including hidden buttons that are not visible on screen. The runner does exactly what is written (no AI, same result every run); the report lists and judges each item. Ask developers to add data-testid and write the selector as testid=name.',
    '直接用选择器操作网页元件,画面上看不到的隐藏按钮也可以。由执行端照写的做(不经 AI,每次结果一样),报告会逐项列出并据此判定。建议请开发在元件加上 data-testid,选择器写 testid=名称。',
    'セレクターでページ要素を直接操作します。画面に表示されない非表示ボタンも対象です。実行側が書かれたとおりに実行し(AI を使わず毎回同じ結果)、レポートで項目ごとに判定します。開発者に data-testid を付けてもらい、セレクターは testid=名前 と書くことを推奨します。',
    '선택자로 페이지 요소를 직접 조작합니다. 화면에 보이지 않는 숨겨진 버튼도 가능합니다. 실행기가 적힌 그대로 수행하며(AI 미사용, 매번 같은 결과) 보고서가 항목별로 판정합니다. 개발자에게 data-testid를 붙여 달라고 하고 선택자는 testid=이름 으로 쓰는 것을 권장합니다.',
  ],
  uses: [
    '三種用途:① 準備(點 / 填隱藏的測試捷徑,例如加金幣)② 檢查(元件在不在、文字或值對不對)③ 禁止(不應出現在 DOM 的元件,例如上線版不該留著的除錯面板)。',
    'Three uses: ① setup (click / fill hidden test shortcuts, e.g. add coins) ② checks (does the element exist, is the text or value right) ③ forbidden (elements that must not be in the DOM, e.g. a debug panel left in production).',
    '三种用途:① 准备(点 / 填隐藏的测试捷径,例如加金币)② 检查(元件在不在、文字或值对不对)③ 禁止(不应出现在 DOM 的元件,例如上线版不该留着的调试面板)。',
    '3 つの用途:① 準備(非表示のテスト用ショートカットをクリック / 入力。例:コイン追加)② チェック(要素があるか、テキストや値が正しいか)③ 禁止(DOM にあってはならない要素。例:本番に残ったデバッグパネル)。',
    '세 가지 용도: ① 준비(숨겨진 테스트 단축 버튼 클릭 / 입력, 예: 코인 추가) ② 검사(요소가 있는지, 텍스트나 값이 맞는지) ③ 금지(DOM에 있으면 안 되는 요소, 예: 운영 버전에 남은 디버그 패널).',
  ],
  rules: [
    '規則:選擇器必須剛好對到 1 個元件(count、禁止除外),對到 0 個或多個都判不通過;元件還沒出現會等(預設 10 秒,可加 wait=20);準備失敗 → 受阻,檢查不通過 → 失敗,禁止的元件出現 → 失敗並列為缺陷。',
    'Rules: a selector must match exactly 1 element (except count and forbidden); 0 or several matches fail. Missing elements are waited for (10 s by default; add wait=20 to change it). Failed setup → blocked; failed check → fail; forbidden element present → fail and a defect.',
    '规则:选择器必须刚好对到 1 个元件(count、禁止除外),对到 0 个或多个都判不通过;元件还没出现会等(默认 10 秒,可加 wait=20);准备失败 → 受阻,检查不通过 → 失败,禁止的元件出现 → 失败并列为缺陷。',
    'ルール:セレクターはちょうど 1 件に一致する必要があります(count と禁止を除く)。0 件や複数件は不合格です。要素が出るまで待ちます(既定 10 秒、wait=20 で変更可)。準備の失敗 → ブロック、チェック不合格 → 失敗、禁止要素あり → 失敗かつ不具合として記録。',
    '규칙: 선택자는 정확히 1개 요소와 일치해야 합니다(count, 금지 제외). 0개나 여러 개면 불합격입니다. 요소가 나타날 때까지 기다립니다(기본 10초, wait=20 으로 변경). 준비 실패 → 차단, 검사 불합격 → 실패, 금지 요소 발견 → 실패 및 결함 등록.',
  ],
  template: ['插入範例', 'Insert example', '插入示例', '例を挿入', '예시 삽입'],
  templateHas: ['已經有 dom: 區塊;用下面的欄位逐行加入', 'A dom: block already exists; add lines with the fields below', '已经有 dom: 区块;用下面的栏位逐行加入', 'dom: ブロックは既にあります。下の欄から 1 行ずつ追加してください', 'dom: 블록이 이미 있습니다. 아래 칸으로 한 줄씩 추가하세요'],
  cSetup: ['開始時:點隱藏的測試捷徑(請換成你們的 testid)', 'At start: click a hidden test shortcut (replace with your testid)', '开始时:点隐藏的测试捷径(请换成你们的 testid)', '開始時:非表示のテスト用ショートカットをクリック(自社の testid に置き換え)', '시작 시: 숨겨진 테스트 단축 버튼 클릭(사용하는 testid로 바꾸세요)'],
  cCheck: ['結束時:檢查元件的文字', 'At the end: check the element text', '结束时:检查元件的文字', '終了時:要素のテキストをチェック', '종료 시: 요소의 텍스트 검사'],
  cForbid: ['全程:這個元件不應該存在', 'Throughout: this element must not exist', '全程:这个元件不应该存在', '全体:この要素は存在してはならない', '전체: 이 요소는 없어야 함'],
  when: ['時機', 'When', '时机', 'タイミング', '시점'],
  wStart: ['開始時', 'At start', '开始时', '開始時', '시작 시'],
  wEnd: ['結束時', 'At the end', '结束时', '終了時', '종료 시'],
  wUrl: ['進入某頁時', 'On reaching a page', '进入某页时', 'ページ到達時', '페이지 도달 시'],
  wForbid: ['全程禁止', 'Forbidden throughout', '全程禁止', '全体で禁止', '전체 금지'],
  urlPart: ['網址包含,例:/lobby', 'URL contains, e.g. /lobby', '网址包含,例:/lobby', 'URL に含む 例:/lobby', 'URL 포함, 예: /lobby'],
  action: ['動作', 'Action', '动作', '動作', '동작'],
  aClick: ['點擊(準備)', 'Click (setup)', '点击(准备)', 'クリック(準備)', '클릭(준비)'],
  aType: ['填入(準備)', 'Fill (setup)', '填入(准备)', '入力(準備)', '입력(준비)'],
  aExists: ['存在(可隱藏)', 'Exists (may be hidden)', '存在(可隐藏)', '存在(非表示可)', '존재(숨김 가능)'],
  aVisible: ['看得見', 'Visible', '看得见', '表示されている', '보임'],
  aHidden: ['存在但看不見', 'Present but hidden', '存在但看不见', '存在するが非表示', '있지만 숨김'],
  aText: ['文字', 'Text', '文字', 'テキスト', '텍스트'],
  aValue: ['欄位值', 'Field value', '栏位值', '入力値', '입력값'],
  aAttr: ['屬性', 'Attribute', '属性', '属性', '속성'],
  aCount: ['數量', 'Count', '数量', '件数', '개수'],
  selector: ['選擇器,例:testid=debug-add-coins', 'Selector, e.g. testid=debug-add-coins', '选择器,例:testid=debug-add-coins', 'セレクター 例:testid=debug-add-coins', '선택자 예: testid=debug-add-coins'],
  attrName: ['屬性名,例:disabled', 'Attribute, e.g. disabled', '属性名,例:disabled', '属性名 例:disabled', '속성명 예: disabled'],
  vType: ['要填入的文字(可用 ${帳號})', 'Text to fill (${account} allowed)', '要填入的文字(可用 ${账号})', '入力するテキスト(${account} 可)', '입력할 텍스트(${account} 사용 가능)'],
  vExpect: ['預期值', 'Expected value', '预期值', '期待値', '예상값'],
  vExpectOpt: ['預期值(可空白 = 只要有這個屬性)', 'Expected value (blank = attribute present)', '预期值(可空白 = 只要有这个属性)', '期待値(空欄 = 属性があれば可)', '예상값(비우면 속성만 확인)'],
  vCount: ['數量', 'Count', '数量', '件数', '개수'],
  contains: ['包含即可', 'Contains', '包含即可', '含めば可', '포함이면 됨'],
  add: ['加入一行', 'Add line', '加入一行', '1 行追加', '한 줄 추가'],
  preview: ['將加入', 'Will add', '将加入', '追加される行', '추가될 줄'],
  notWeb: ['DOM 步驟只在網頁 App 執行;這個 App 不是網頁,存了也不會執行。', 'DOM steps only run for web apps; this app is not a web app.', 'DOM 步骤只在网页 App 执行;这个 App 不是网页,存了也不会执行。', 'DOM ステップはウェブアプリでのみ実行されます。このアプリはウェブではありません。', 'DOM 단계는 웹 앱에서만 실행됩니다. 이 앱은 웹 앱이 아닙니다.'],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);

const ACTIONS: Array<[DomBuilderAction, keyof typeof T]> = [
  ['click', 'aClick'], ['type', 'aType'], ['exists', 'aExists'], ['visible', 'aVisible'], ['hidden', 'aHidden'],
  ['text', 'aText'], ['value', 'aValue'], ['attr', 'aAttr'], ['count', 'aCount'],
];

/**
 * 案例編輯頁的「DOM 步驟」小幫手:說明 + 插入範例 + 逐行組字(不用背格式)。
 * 只改 YAML 文字,實際驗證在存檔時由後端做(寫錯會指出第幾行)。
 */
export function DomStepsHelper({ yaml, onYaml, lang, isWeb }: { yaml: string; onYaml: (y: string) => void; lang: RLang; isWeb: boolean }) {
  const has = hasDomBlock(yaml);
  const [open, setOpen] = useState(has);
  const [when, setWhen] = useState<DomWhen>('start');
  const [urlPart, setUrlPart] = useState('');
  const [action, setAction] = useState<DomBuilderAction>('click');
  const [selector, setSelector] = useState('');
  const [value, setValue] = useState('');
  const [attr, setAttr] = useState('');
  const [contains, setContains] = useState(false);
  const line = buildDomLine({ when, urlPart, action, selector, value, attr, contains });
  const showValue = when !== 'forbid' && (DOM_NEEDS_VALUE.has(action) || action === 'attr');
  const showContains = when !== 'forbid' && (action === 'text' || action === 'value' || (action === 'attr' && value !== ''));

  function add() {
    if (!line) return;
    onYaml(appendDomLine(yaml, line));
    setSelector('');
    setValue('');
  }

  return (
    <details className="ctl domh" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="ctl__legend domh__summary">{tx('title', lang)}</summary>
      {!isWeb && <p className="ctl__error">{tx('notWeb', lang)}</p>}
      <p className="ctl__hint">{tx('hint', lang)}</p>
      <p className="ctl__hint">{tx('uses', lang)}</p>
      <p className="ctl__hint">{tx('rules', lang)}</p>
      <div className="domh__row">
        <button
          type="button"
          className="domh__btn"
          disabled={has}
          title={has ? tx('templateHas', lang) : undefined}
          onClick={() => onYaml(appendDomTemplate(yaml, { setup: tx('cSetup', lang), check: tx('cCheck', lang), forbid: tx('cForbid', lang) }))}
        >
          {tx('template', lang)}
        </button>
        {has && <span className="ctl__hint domh__inline">{tx('templateHas', lang)}</span>}
      </div>
      <div className="domh__row">
        <select className="domh__input" value={when} onChange={(e) => setWhen(e.target.value as DomWhen)} aria-label={tx('when', lang)}>
          <option value="start">{tx('wStart', lang)}</option>
          <option value="end">{tx('wEnd', lang)}</option>
          <option value="url">{tx('wUrl', lang)}</option>
          <option value="forbid">{tx('wForbid', lang)}</option>
        </select>
        {when === 'url' && (
          <input className="domh__input" value={urlPart} onChange={(e) => setUrlPart(e.target.value)} placeholder={tx('urlPart', lang)} aria-label={tx('urlPart', lang)} spellCheck={false} />
        )}
        {when !== 'forbid' && (
          <select className="domh__input" value={action} onChange={(e) => setAction(e.target.value as DomBuilderAction)} aria-label={tx('action', lang)}>
            {ACTIONS.map(([id, k]) => <option key={id} value={id}>{tx(k, lang)}</option>)}
          </select>
        )}
        <input className="domh__input domh__input--wide" value={selector} onChange={(e) => setSelector(e.target.value)} placeholder={tx('selector', lang)} aria-label={tx('selector', lang)} spellCheck={false} />
        {when !== 'forbid' && action === 'attr' && (
          <input className="domh__input" value={attr} onChange={(e) => setAttr(e.target.value)} placeholder={tx('attrName', lang)} aria-label={tx('attrName', lang)} spellCheck={false} />
        )}
        {showValue && (
          <input
            className="domh__input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={tx(action === 'type' ? 'vType' : action === 'count' ? 'vCount' : action === 'attr' ? 'vExpectOpt' : 'vExpect', lang)}
            aria-label={tx(action === 'type' ? 'vType' : action === 'count' ? 'vCount' : 'vExpect', lang)}
            inputMode={action === 'count' ? 'numeric' : undefined}
            spellCheck={false}
          />
        )}
        {showContains && (
          <label className="domh__check">
            <input type="checkbox" checked={contains} onChange={(e) => setContains(e.target.checked)} />
            {tx('contains', lang)}
          </label>
        )}
        <button type="button" className="domh__btn domh__btn--primary" disabled={!line} onClick={add}>{tx('add', lang)}</button>
      </div>
      {line && (
        <p className="ctl__hint">
          {tx('preview', lang)}:<code className="domh__code">- {line}</code>
        </p>
      )}
    </details>
  );
}
