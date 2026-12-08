import type { Acceptance, AcceptanceCriterion, EvidenceStep, NonSlotCredit } from './reportTypes.ts';
import { STATUS_TEXT, tr, txt, type RLang, type TextKey } from './reportText.ts';
import { pick5, quote } from '../../i18n/locale5.ts';

/** 類型驗收重點(PA-AS 1.1)的固定文字。 */
const G = {
  title: ['這份報告的驗收重點', 'What this report checks for this genre', '这份报告的验收重点', 'このレポートの検収ポイント', '이 보고서의 검수 포인트'],
  undefinedGenre: ['類型「{g}」尚未定義專屬驗收項目,只用通用項目判定。', 'Genre "{g}" has no specific criteria yet; only the general items are used.', '类型「{g}」尚未定义专属验收项目,只用通用项目判定。', 'ジャンル「{g}」には専用の検収項目がまだないため、共通項目のみで判定します。', '장르 "{g}"에는 전용 검수 항목이 아직 없어 공통 항목으로만 판정합니다.'],
  skipped: ['因指標未追蹤而不列:{x}', 'Omitted because the metric is not tracked: {x}', '因指标未追踪而不列:{x}', '指標を追跡していないため除外:{x}', '지표를 추적하지 않아 제외: {x}'],
  legacy: ['舊版標準(PA-AS 1.0):只有通用驗收項目,未套用類型驗收。', 'Legacy standard (PA-AS 1.0): general criteria only, no genre criteria applied.', '旧版标准(PA-AS 1.0):只有通用验收项目,未套用类型验收。', '旧基準(PA-AS 1.0):共通項目のみで、ジャンル別検収は適用されていません。', '구 기준(PA-AS 1.0): 공통 항목만 있고 장르 검수는 적용되지 않았습니다.'],
  notCovered: ['本次未涵蓋', 'Not covered', '本次未涵盖', '今回は対象外', '이번에는 미포함'],
  genreTag: ['類型', 'Genre', '类型', 'ジャンル', '장르'],
  advisory: ['僅供參考', 'For reference', '仅供参考', '参考', '참고용'],
  advisoryTip: ['涵蓋度提醒:照常判定並列出,但不影響結論', 'Coverage reminder: judged and listed as usual, but it does not affect the verdict', '涵盖度提醒:照常判定并列出,但不影响结论', 'カバレッジの注意:通常どおり判定して表示しますが、結論には影響しません', '커버리지 알림: 평소처럼 판정·표시하지만 결론에는 영향을 주지 않습니다'],
  domTag: ['DOM 操作', 'DOM action', 'DOM 操作', 'DOM 操作', 'DOM 조작'],
  domTip: ['DOM 操作(玩家在畫面上無法操作):執行端依測試腳本的選擇器直接操作,不算進 AI 指標', 'DOM action (players cannot do this on screen): the runner acts on the DOM by the test script\'s selector; not counted in AI metrics', 'DOM 操作(玩家在画面上无法操作):执行端依测试脚本的选择器直接操作,不计入 AI 指标', 'DOM 操作(プレイヤーは画面上で操作できません):実行側がテストスクリプトのセレクターで直接操作し、AI 指標には含めません', 'DOM 조작(플레이어가 화면에서 할 수 없음): 실행기가 테스트 스크립트의 선택자로 직접 조작하며 AI 지표에는 포함하지 않습니다'],
  domHidden: ['隱藏元件', 'hidden element', '隐藏元件', '非表示の要素', '숨겨진 요소'],
  domVisible: ['看得見的元件', 'visible element', '看得见的元件', '表示されている要素', '보이는 요소'],
} as const;

/**
 * 驗收結論與標準:一次測試只有一個結論(與任務列表、報告封面同一個值)。
 * 每個驗收項目列出要求來源、門檻、實際值、歸因與證據步驟;證據步驟可直接點開當步截圖。
 * RTP 帳務逐筆列出量測區間與非拉霸收入,每個數字都對應到讀到它的步驟。
 */

const RESULT_KEY: Record<AcceptanceCriterion['result'], TextKey | null> = {
  pass: null,
  fail: null,
  not_evaluable: 'acNotEvaluable',
  not_applicable: 'acNotApplicable',
};
const ATTR_KEY: Record<string, TextKey> = {
  game: 'attrGame',
  test_execution: 'attrExecution',
  environment: 'attrEnvironment',
  ai_agent: 'attrAi',
  data: 'attrData',
};
const BASIS_KEY: Record<NonSlotCredit['basis'], TextKey> = {
  obs: 'basisObs',
  balance_diff: 'basisBalanceDiff',
  ai_read: 'basisAiRead',
  none_seen: 'basisNoneSeen',
  unresolved: 'basisUnresolved',
};
const fmt = (n: number) => n.toLocaleString('en-US');

function resultLabel(c: AcceptanceCriterion, lang: RLang): string {
  if (c.notExercised) return pick5(G.notCovered, lang);
  const k = RESULT_KEY[c.result];
  if (k) return txt(k, lang);
  return tr(STATUS_TEXT[c.result]!, lang);
}

export function AcceptancePanel({
  acceptance: a,
  evidence,
  lang,
  onOpenImage,
  onOpenFinding,
}: {
  acceptance: Acceptance;
  evidence: EvidenceStep[];
  lang: RLang;
  onOpenImage: (url: string) => void;
  onOpenFinding: (id: string) => void;
}) {
  const byIndex = new Map(evidence.map((s) => [s.index, s] as const));
  const refTitle = new Map(a.references.map((r) => [r.id, r.title] as const));

  /** 證據步驟:有截圖就直接開圖;滑過顯示該步 AI 的觀察與說明。 */
  const Step = ({ n }: { n: number }) => {
    const s = byIndex.get(n);
    const img = s?.annotatedUrl ?? s?.screenshotUrl;
    const tip = s ? `#${n} ${s.screen} · ${s.action}${s.thinking ? `\n${s.thinking.slice(0, 220)}` : ''}` : `#${n}`;
    return img ? (
      <button type="button" className="srep__ac-step" title={tip} onClick={() => onOpenImage(img)}>#{n}</button>
    ) : (
      <span className="srep__ac-step srep__ac-step--noimg" title={tip}>#{n}</span>
    );
  };
  const Steps = ({ list }: { list: number[] }) => {
    const uniq = [...new Set(list)].sort((x, y) => x - y);
    if (!uniq.length) return <span className="srep__muted">—</span>;
    const head = uniq.slice(0, 8);
    return (
      <span className="srep__ac-steps">
        {head.map((n) => <Step key={n} n={n} />)}
        {uniq.length > head.length && <span className="srep__muted">+{uniq.length - head.length}</span>}
      </span>
    );
  };

  return (
    <div className="srep__ac">
      <div className={`srep__ac-verdict srep__ac-verdict--${a.verdict}`}>
        <strong>{tr(STATUS_TEXT[a.verdict]!, lang)}</strong>
        <span>{tr(a.verdictReason, lang)}</span>
        <small className="srep__mono">{txt('acStandard', lang)} {a.standard}{a.decidedBy.length ? ` · ${txt('acDecidedBy', lang)}:${a.decidedBy.join(', ')}` : ''}</small>
      </div>

      {/* 這份報告用哪個類型的標準判(拉霸看帳務、MMORPG 看連線…);舊報告標明只有通用項目。 */}
      <div className="srep__ac-focus">
        <strong>{pick5(G.title, lang)}</strong>
        {a.genreFocus ? (
          <>
            {a.genreFocus.sets.map((s) => (
              <p key={s.label.zh}><span className="srep__ac-level srep__ac-level--genre">{tr(s.label, lang)}</span> {tr(s.focus, lang)}</p>
            ))}
            {a.genreFocus.undefinedGenres.length > 0 && (
              <p className="srep__muted">{pick5(G.undefinedGenre, lang).replace('{g}', a.genreFocus.undefinedGenres.join(', '))}</p>
            )}
            {a.genreFocus.skipped.length > 0 && (
              <p className="srep__muted">{pick5(G.skipped, lang).replace('{x}', a.genreFocus.skipped.map((s) => `${s.id} ${tr(s.title, lang)}`).join(', '))}</p>
            )}
          </>
        ) : (
          <p className="srep__muted">{pick5(G.legacy, lang)}</p>
        )}
      </div>

      {a.criteria.some((c) => c.group === 'dom') && <p className="srep__muted">{pick5(G.domTip, lang)}</p>}

      <div className="srep__table-wrap">
        <table className="srep__table srep__ac-table">
          <thead>
            <tr>
              <th>{txt('acId', lang)}</th>
              <th>{txt('acItem', lang)}</th>
              <th>{txt('acLevel', lang)}</th>
              <th>{txt('acThreshold', lang)}</th>
              <th>{txt('acActual', lang)}</th>
              <th>{txt('acResult', lang)}</th>
              <th>{txt('acAttribution', lang)}</th>
              <th>{txt('acEvidence', lang)}</th>
            </tr>
          </thead>
          <tbody>
            {a.criteria.map((c) => (
              <tr key={c.id} className={`srep__ac-row srep__ac-row--${c.notExercised ? 'not_covered' : c.result}${a.decidedBy.includes(c.id) ? ' is-decisive' : ''}`}>
                <td className="srep__mono">
                  {c.id}
                  {c.group === 'genre' && <div><span className="srep__ac-level srep__ac-level--genre">{pick5(G.genreTag, lang)}</span></div>}
                  {c.group === 'dom' && <div><span className="srep__ac-level srep__ac-level--should" title={pick5(G.domTip, lang)}>{pick5(G.domTag, lang)}</span></div>}
                </td>
                <td>
                  <strong>{tr(c.title, lang)}</strong>
                  <div className="srep__muted">{tr(c.requirement, lang)}</div>
                  {c.sources.filter((s) => s.quote || s.kind === 'standard').map((s, i) => (
                    <div key={i} className="srep__ac-src">
                      {s.kind === 'case' ? `${txt('acCaseQuote', lang)}:${quote(s.quote ?? '', lang)}` : `${txt('acSource', lang)}:${refTitle.get(s.ref) ?? s.ref}`}
                    </div>
                  ))}
                  {c.note && <div className="srep__ac-note">{tr(c.note, lang)}</div>}
                  {c.dom?.html && (
                    <div className="srep__ac-src">
                      {c.dom.visible !== undefined && <span className="srep__muted">{pick5(c.dom.visible ? G.domVisible : G.domHidden, lang)}{c.dom.frameUrl ? ` · iframe ${c.dom.frameUrl}` : ''}</span>}
                      <code className="srep__mono" style={{ display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 96, overflow: 'auto' }}>{c.dom.html}</code>
                    </div>
                  )}
                </td>
                <td>
                  <span className={`srep__ac-level srep__ac-level--${c.level}`}>{txt(c.level === 'must' ? 'acMust' : 'acShould', lang)}</span>
                  {c.advisory && <div><span className="srep__ac-level srep__ac-level--should" title={pick5(G.advisoryTip, lang)}>{pick5(G.advisory, lang)}</span></div>}
                </td>
                <td>{c.threshold ? tr(c.threshold, lang) : '—'}</td>
                <td>{c.actual ? tr(c.actual, lang) : '—'}</td>
                <td>
                  <span className={`srep__ac-result srep__ac-result--${c.result}`}>{resultLabel(c, lang)}</span>
                  <div className="srep__muted">{txt(c.basis === 'deterministic' ? 'acDeterministic' : 'acAiEvaluation', lang)}</div>
                </td>
                <td>{c.attribution ? txt(ATTR_KEY[c.attribution]!, lang) : '—'}</td>
                <td>
                  <Steps list={c.evidenceSteps} />
                  {c.relatedFindings.length > 0 && (
                    <div className="srep__ac-steps">
                      {c.relatedFindings.map((id) => (
                        <button key={id} type="button" className="srep__ac-step" onClick={() => onOpenFinding(id)}>{id}</button>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {a.rtp && (
        <>
          <h3 className="srep__h3">{txt('rtpLedger', lang)}</h3>
          <p className="srep__muted">{txt('rtpFormula', lang)}:{tr(a.rtp.formula, lang)}</p>
          <div className="srep__ac-kpis">
            <div><span>{txt('rtpNet', lang)}</span><strong>{a.rtp.rtpNet !== null ? `${a.rtp.rtpNet}%` : txt('rtpNotComputable', lang)}</strong></div>
            <div><span>{txt('rtpGross', lang)}</span><strong>{a.rtp.rtpGross}%</strong></div>
            <div><span>{txt('rtpSpins', lang)}</span><strong>{fmt(a.rtp.spins)}</strong></div>
            <div><span>{txt('rtpWagered', lang)}</span><strong>{fmt(a.rtp.wagered)}</strong></div>
            <div><span>{txt('rtpDelta', lang)}</span><strong>{a.rtp.balanceDelta >= 0 ? '+' : ''}{fmt(a.rtp.balanceDelta)}</strong></div>
            <div><span>{txt('rtpCredits', lang)}</span><strong>{fmt(a.rtp.creditsInWindow)}</strong></div>
          </div>

          <h4 className="srep__h4">{txt('rtpWindows', lang)}</h4>
          <div className="srep__table-wrap">
            <table className="srep__table">
              <thead>
                <tr>
                  <th>{txt('rtpWindow', lang)}</th>
                  <th>{txt('rtpBet', lang)}</th>
                  <th>{txt('rtpCounter', lang)}</th>
                  <th>{txt('rtpSpins', lang)}</th>
                  <th>{txt('rtpWagered', lang)}</th>
                  <th>{txt('rtpBalance', lang)}</th>
                  <th>{txt('rtpDelta', lang)}</th>
                </tr>
              </thead>
              <tbody>
                {a.rtp.windows.map((w) => (
                  <tr key={w.id}>
                    <td className="srep__mono">{w.id}{w.segment > 1 ? ` · ${w.segment}` : ''}</td>
                    <td>{fmt(w.bet)}</td>
                    <td>
                      {fmt(w.counterStart.value)} <Step n={w.counterStart.step} /> → {fmt(w.counterEnd.value)} <Step n={w.counterEnd.step} />
                    </td>
                    <td>{fmt(w.spins)}</td>
                    <td>{fmt(w.wagered)}</td>
                    <td>
                      {fmt(w.balanceStart.value)} <Step n={w.balanceStart.step} /> → {fmt(w.balanceEnd.value)} <Step n={w.balanceEnd.step} />
                    </td>
                    <td>{w.balanceDelta >= 0 ? '+' : ''}{fmt(w.balanceDelta)}</td>
                  </tr>
                ))}
                <tr className="srep__ac-total">
                  <td>{txt('rtpTotal', lang)}</td>
                  <td>—</td>
                  <td>—</td>
                  <td>{fmt(a.rtp.spins)}</td>
                  <td>{fmt(a.rtp.wagered)}</td>
                  <td>—</td>
                  <td>{a.rtp.balanceDelta >= 0 ? '+' : ''}{fmt(a.rtp.balanceDelta)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h4 className="srep__h4">{txt('rtpCredits', lang)}</h4>
          {a.rtp.credits.length === 0 ? (
            <p className="srep__muted">{txt('rtpNoCredits', lang)}</p>
          ) : (
            <div className="srep__table-wrap">
              <table className="srep__table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>{txt('observed', lang)}</th>
                    <th>{txt('rtpAmount', lang)}</th>
                    <th>{txt('rtpCreditBasis', lang)}</th>
                    <th>{txt('rtpInWindow', lang)}</th>
                    <th>{txt('acEvidence', lang)}</th>
                  </tr>
                </thead>
                <tbody>
                  {a.rtp.credits.map((c) => (
                    <tr key={c.id} className={c.basis === 'unresolved' && c.windowId ? 'srep__ac-row--fail' : ''}>
                      <td className="srep__mono">{c.id}</td>
                      <td>{c.screen}</td>
                      <td>{c.amount === null ? '—' : fmt(c.amount)}</td>
                      <td>
                        {txt(BASIS_KEY[c.basis], lang)}
                        <div className="srep__muted">{tr(c.note, lang)}{c.quote ? `(${quote(c.quote, lang)})` : ''}</div>
                      </td>
                      <td>{c.windowId ?? '—'}</td>
                      <td><Steps list={c.steps} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h4 className="srep__h4">{txt('rtpStats', lang)}</h4>
          <dl className="srep__facts">
            <div><dt>{txt('rtpSigma', lang)}</dt><dd>{a.rtp.stats.sigma}({txt(a.rtp.stats.sigmaSource === 'spec' ? 'rtpSigmaSpec' : 'rtpSigmaAssumed', lang)})</dd></div>
            <div><dt>{txt('rtpCi', lang)}</dt><dd>{a.rtp.stats.ci95Pp !== null ? `±${a.rtp.stats.ci95Pp} pp` : '—'}</dd></div>
            <div><dt>{txt('rtpFor1pp', lang)}</dt><dd>{fmt(a.rtp.stats.spinsFor1Pp)}</dd></div>
            {a.rtp.stats.expectedRtp !== undefined && <div><dt>Expected RTP</dt><dd>{a.rtp.stats.expectedRtp}%{a.rtp.stats.z !== undefined ? `(z = ${a.rtp.stats.z})` : ''}</dd></div>}
          </dl>
        </>
      )}

      <details className="srep__ac-details">
        <summary>{txt('acRules', lang)}</summary>
        <ol>{a.rules.map((r, i) => <li key={i}>{tr(r, lang)}</li>)}</ol>
      </details>
      <details className="srep__ac-details">
        <summary>{txt('acRefs', lang)}</summary>
        <ul>
          {a.references.map((r) => (
            <li key={r.id}>
              <a href={r.url} target="_blank" rel="noreferrer noopener">{r.title}</a>
              <div className="srep__muted">{tr(r.use, lang)}</div>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
