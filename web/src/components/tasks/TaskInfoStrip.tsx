import type { KeyboardEvent, ReactNode } from 'react';
import type { TaskMeta } from '../../api/useJobStream.ts';
import { modelLabel, PROVIDER_LABEL, providerOf } from '../modelProvider.ts';
import { useI18n } from '../../i18n/I18nProvider.tsx';
import { InfoIcon, type InfoIconName } from './InfoIcon.tsx';
import { usd4 } from '../money.ts';
import { shortUser } from '../userLabel.ts';
import { loc5, pick5, type L5 } from '../../i18n/locale5.ts';

/**
 * 任務資訊精簡列:一排 icon 晶片(知識庫 / 裝置 / 三個模型 / 花費 / Token)。
 * 只顯示最必要的值;說明與完整數值放在滑鼠移過 / 鍵盤聚焦時的提示框,不佔版面。
 */
function Chip({ id, icon, tone, children, tip, onClick }: { id: string; icon: InfoIconName; tone?: string; children: ReactNode; tip: ReactNode; onClick?: () => void }) {
  const tipId = `chip-tip-${id}`;
  return (
    <li className="dchip" data-chip={id}>
      <span
        className={`dchip__body${onClick ? ' is-clickable' : ''}`}
        tabIndex={0}
        aria-describedby={tipId}
        {...(onClick ? { role: 'button', onClick, onKeyDown: (e: KeyboardEvent<HTMLSpanElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } } : {})}
      >
        <span className={`dchip__icon ${tone ? `dchip__icon--${tone}` : ''}`}>
          <InfoIcon name={icon} size={14} />
        </span>
        <span className="dchip__text">{children}</span>
      </span>
      <span role="tooltip" id={tipId} className="dchip__tip">{tip}</span>
    </li>
  );
}

const kfmt = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}K` : String(n));

/** 頁首費用提示:金額包含哪些項目(五語)。 */
const COST_TIP: L5 = [
  '包含 AI 模型、執行環境、真機、知識庫查詢、網路與 S3 請求;點一下看明細',
  'Includes AI models, runtime, real device, knowledge base, network and S3 requests; click for the breakdown',
  '包含 AI 模型、执行环境、真机、知识库查询、网络与 S3 请求;点一下看明细',
  'AI モデル・実行環境・実機・ナレッジベース・ネットワーク・S3 リクエストを含みます。クリックで明細',
  'AI 모델·실행 환경·실기기·지식 베이스·네트워크·S3 요청 포함, 클릭하면 내역 표시',
];

export function TaskInfoStrip({ meta, kbNames, totalUsd, onCostClick }: { meta: TaskMeta | undefined; kbNames: Map<string, string>; totalUsd?: number; onCostClick?: () => void }) {
  const { t, locale } = useI18n();
  if (!meta) return null;
  const kbLabels = meta.knowledgeBaseIds.map((id) => kbNames.get(id) ?? id);
  const seatModel = (seat: string): string | undefined =>
    meta.seats.find((s) => s.seat === seat)?.modelId ?? (seat === 'vlm' ? meta.vlmModel : undefined);
  const roles: Array<{ seat: string; icon: InfoIconName; label: string; hint: string }> = [
    { seat: 'agent', icon: 'gamepad', label: t('detail.roleAgent'), hint: t('detail.roleAgentHint') },
    { seat: 'vlm', icon: 'eye', label: t('detail.roleVlm'), hint: t('detail.roleVlmHint') },
    { seat: 'subagent', icon: 'sparkle', label: t('detail.roleSubagent'), hint: t('detail.roleSubagentHint') },
  ];
  const fmtUsd = usd4;

  return (
    <ul className="dchips" aria-label={t('detail.info')}>
      {meta.submittedBy && (
        <Chip id="by" icon="user" tip={<><b>{t('tasks.submittedBy')}</b><span className="dchip__mono">{meta.submittedBy}</span></>}>
          {shortUser(meta.submittedBy)}
        </Chip>
      )}
      {kbLabels.length > 0 && (
        <Chip id="kb" icon="book" tip={<><b>{t('detail.knowledgeBases')}</b>{kbLabels.map((l) => <span key={l}>{l}</span>)}</>}>
          {kbLabels[0]}{kbLabels.length > 1 ? ` +${kbLabels.length - 1}` : ''}
        </Chip>
      )}
      {meta.deviceModel && (
        <Chip id="device" icon="phone" tip={<><b>{t('detail.ranOnDevice')}</b><span>{meta.deviceModel}</span></>}>
          {meta.deviceModel}
        </Chip>
      )}
      {roles.map((r) => {
        const modelId = seatModel(r.seat);
        if (!modelId) return null;
        return (
          <Chip
            key={r.seat}
            id={r.seat}
            icon={r.icon}
            tone={r.seat}
            tip={<><b>{r.label}</b><span>{r.hint}</span><span className="dchip__mono">{PROVIDER_LABEL[providerOf(modelId)]} · {modelId}</span></>}
          >
            {modelLabel(modelId).replace(/^[^·]+·\s*/, '')}
          </Chip>
        );
      })}
      {(totalUsd !== undefined || meta.billableSpendUsd !== undefined) && (
        <Chip
          id="cost"
          icon="coin"
          tone="cost"
          {...(onCostClick ? { onClick: onCostClick } : {})}
          tip={<><b>{t('detail.cost')}</b><span>{fmtUsd(totalUsd ?? meta.billableSpendUsd)}</span><span>{pick5(COST_TIP, loc5(locale))}</span><span>{t('detail.budget')} {meta.budgetUsd !== undefined ? fmtUsd(meta.budgetUsd) : t('tasks.unlimited')}</span></>}
        >
          {fmtUsd(totalUsd ?? meta.billableSpendUsd)}
        </Chip>
      )}
      {meta.tokens && (
        <Chip
          id="tokens"
          icon="hash"
          tip={<><b>{t('detail.tokens')}</b><span className="dchip__mono">↑ {meta.tokens.input.toLocaleString()} · ↓ {meta.tokens.output.toLocaleString()}</span></>}
        >
          ↑{kfmt(meta.tokens.input)} ↓{kfmt(meta.tokens.output)}
        </Chip>
      )}
    </ul>
  );
}
