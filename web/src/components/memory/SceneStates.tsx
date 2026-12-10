import { useEffect, useState } from 'react';
import { apiGet } from '../../api/client.ts';
import { pick5 } from '../../i18n/locale5.ts';
import type { RLang } from '../report/reportText.ts';

/** 場景上的一個狀態(彈窗 / 中獎結算 / 教學 / 載入);格式見 agent/memoryGraph.mjs 的 GraphState。 */
export interface SceneState {
  id: string;
  kind: string;
  name: string;
  count: number;
  aliases?: Record<string, number>;
  ops?: Array<{ kind: string; target: string; hitCount: number; missCount: number }>;
  shotId?: string;
  lastSeenAt?: string;
}

const T = {
  intro: [
    '遊戲每次玩畫面都不一樣:彈窗、中獎動畫、教學、載入不會各自變成一張新畫面,而是記在玩家當時所在的場景底下。AI 遇到時會先照這裡學到的方式處理掉,再回到原本要做的事。',
    'Game screens differ every run: popups, win animations, tutorials and loading screens do not become new screens; they are recorded under the scene the player was in. When the AI meets one, it handles it the way learned here, then continues.',
    '游戏每次玩画面都不一样:弹窗、中奖动画、教学、加载不会各自变成一张新画面,而是记在玩家当时所在的场景底下。AI 遇到时会先照这里学到的方式处理掉,再回到原本要做的事。',
    'ゲーム画面は毎回異なります。ポップアップ・当選演出・チュートリアル・読み込みは新しい画面にはならず、その時プレイヤーがいたシーンの下に記録されます。AI はここで学んだ方法で処理してから、本来の作業に戻ります。',
    '게임 화면은 매번 다릅니다. 팝업, 당첨 연출, 튜토리얼, 로딩은 새 화면이 되지 않고 플레이어가 있던 장면 아래에 기록됩니다. AI는 여기서 배운 방법으로 처리한 뒤 원래 하던 일로 돌아갑니다.',
  ],
  empty: ['這個場景還沒有出現過彈窗或其他狀態。', 'No popups or other states have appeared on this scene yet.', '这个场景还没有出现过弹窗或其他状态。', 'このシーンではまだポップアップなどの状態は出ていません。', '이 장면에는 아직 팝업 등의 상태가 나타나지 않았습니다.'],
  popup: ['彈窗', 'Popup', '弹窗', 'ポップアップ', '팝업'],
  result: ['中獎 / 結算', 'Win / result', '中奖 / 结算', '当選 / 結果', '당첨 / 결과'],
  tutorial: ['教學', 'Tutorial', '教学', 'チュートリアル', '튜토리얼'],
  loading: ['載入', 'Loading', '加载', '読み込み', '로딩'],
  times: ['出現 {n} 次', 'Seen {n}×', '出现 {n} 次', '{n} 回出現', '{n}회 등장'],
  how: ['處理方式:', 'Handled by: ', '处理方式:', '処理方法:', '처리 방법: '],
  noHow: ['還沒學到怎麼處理(AI 會自己判斷)', 'Not learned yet (the AI decides)', '还没学到怎么处理(AI 会自己判断)', '処理方法は未学習(AI が判断)', '처리 방법 미학습(AI가 판단)'],
  okMiss: ['成功 {h} / 無效 {m}', '{h} ok / {m} no effect', '成功 {h} / 无效 {m}', '成功 {h} / 無効 {m}', '성공 {h} / 무효 {m}'],
  aliases: ['AI 也叫它:', 'Also called: ', 'AI 也叫它:', '別名:', '다른 이름: '],
} as const;
const tx = (k: keyof typeof T, lang: RLang) => pick5(T[k], lang);
const KIND_ORDER = ['popup', 'result', 'tutorial', 'loading'];

/** 場景工作區的「彈窗 / 狀態」分頁:這個場景上出現過的狀態、次數、截圖與處理方式。 */
export function SceneStates({ appId, states, lang }: { appId: string; states: SceneState[]; lang: RLang }) {
  const [shots, setShots] = useState<Record<string, string>>({});
  useEffect(() => {
    let stop = false;
    const ids = [...new Set(states.map((s) => s.shotId).filter((x): x is string => Boolean(x)))].slice(0, 40);
    void Promise.all(ids.map(async (id) => {
      try {
        const { url } = await apiGet<{ url: string }>(`/memory/screenshot?app=${encodeURIComponent(appId)}&page=${encodeURIComponent(id)}`);
        return [id, url] as const;
      } catch {
        return [id, ''] as const;
      }
    })).then((list) => { if (!stop) setShots(Object.fromEntries(list.filter(([, u]) => u))); });
    return () => { stop = true; };
  }, [appId, states]);

  const sorted = [...states].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.count - a.count);
  return (
    <div className="scene-states">
      <p className="studio__muted">{tx('intro', lang)}</p>
      {sorted.length === 0 ? (
        <p className="studio__empty">{tx('empty', lang)}</p>
      ) : (
        <ul className="scene-states__list">
          {sorted.map((s) => {
            const how = [...(s.ops ?? [])].sort((a, b) => b.hitCount - a.hitCount)[0];
            const kindKey = (KIND_ORDER.includes(s.kind) ? s.kind : 'popup') as 'popup' | 'result' | 'tutorial' | 'loading';
            const others = Object.keys(s.aliases ?? {}).filter((n) => n !== s.name).slice(0, 3);
            return (
              <li key={s.id} className="scene-states__item">
                <div className="scene-states__thumb">
                  {s.shotId && shots[s.shotId] ? <img src={shots[s.shotId]} alt={s.name} loading="lazy" /> : <div className="scene-states__noimg" />}
                </div>
                <div className="scene-states__body">
                  <div>
                    <span className={`studio__chip scene-states__kind scene-states__kind--${kindKey}`}>{tx(kindKey, lang)}</span>{' '}
                    <strong>{s.name}</strong>
                  </div>
                  <div className="studio__muted">{tx('times', lang).replace('{n}', String(s.count))}</div>
                  {s.kind !== 'loading' && (
                    <div className="studio__muted">
                      {how
                        ? <>{tx('how', lang)}<code>{how.kind} {how.target}</code> · {tx('okMiss', lang).replace('{h}', String(how.hitCount)).replace('{m}', String(how.missCount))}</>
                        : tx('noHow', lang)}
                    </div>
                  )}
                  {others.length > 0 && <div className="studio__muted">{tx('aliases', lang)}{others.join(' / ')}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
