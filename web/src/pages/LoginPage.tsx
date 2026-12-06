import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthProvider.tsx';
import { LanguageSelect } from '../components/LanguageSelect.tsx';
import { isAuthConfigured } from '../config.ts';
import { useI18n } from '../i18n/I18nProvider.tsx';
import { InfoIcon, type InfoIconName } from '../components/tasks/InfoIcon.tsx';
import { LoginIllustration } from '../components/LoginIllustration.tsx';
import { BrandMark, ThemeGlyph } from '../components/BrandMark.tsx';
import { useTheme } from '../theme/ThemeProvider.tsx';
import './LoginPage.css';

/** [繁中, English, 简中, 日本語, 한국어] */
type L5 = readonly [string, string, string, string, string];
const LOC_IDX: Record<string, number> = { 'zh-Hant': 0, en: 1, 'zh-Hans': 2, ja: 3, ko: 4 };

/**
 * 登入頁左側:一句話 + 一張圖講完這是什麼(AI 看畫面 → 自己點 → 交出報告),
 * 再用四個「圖示 + 短句」講它能做什麼。字刻意少,細節留給登入後的使用說明。
 */
const INTRO = {
  eyebrow: ['AI 遊戲與 App 測試平台', 'AI testing platform for games and apps', 'AI 游戏与 App 测试平台', 'AI ゲーム・アプリテスト基盤', 'AI 게임·앱 테스트 플랫폼'] as L5,
  headline: ['讓 AI 替你把遊戲測完', 'Let AI play through your tests', '让 AI 替你把游戏测完', 'テストは AI にプレイさせる', '테스트는 AI가 직접 플레이'] as L5,
  lead: [
    '用一句話描述要測什麼,AI 看著畫面親手操作,跑完交出有證據的報告。',
    'Describe the test in one sentence. The AI plays it by looking at the screen and hands back a report with evidence.',
    '用一句话描述要测什么,AI 看着画面亲手操作,跑完交出有证据的报告。',
    'テスト内容を一文で書くだけ。AI が画面を見て操作し、証拠付きのレポートを返します。',
    '테스트할 내용을 한 문장으로 쓰면 AI가 화면을 보며 직접 조작하고 증거가 담긴 보고서를 돌려줍니다.',
  ] as L5,
  pipeline: [
    { icon: 'phone', name: ['截圖', 'Capture', '截图', 'キャプチャ', '캡처'] },
    { icon: 'eye', name: ['理解', 'Understand', '理解', '理解', '이해'] },
    { icon: 'sparkle', name: ['決策', 'Decide', '决策', '判断', '결정'] },
    { icon: 'hand', name: ['操作', 'Act', '操作', '操作', '조작'] },
    { icon: 'chart', name: ['報告', 'Report', '报告', 'レポート', '보고'] },
  ] as ReadonlyArray<{ icon: InfoIconName; name: L5 }>,
  /** 能做什麼:四個圖示 + 短句(取代原本的四組「痛點 → 解法」長句)。 */
  highlights: [
    { icon: 'eye', text: ['看畫面就會測', 'Tests by looking at the screen', '看画面就会测', '画面を見てテスト', '화면만 보고 테스트'] },
    { icon: 'play', text: ['整場錄影・自動判定', 'Full recording, automatic verdicts', '整场录像・自动判定', '全編録画・自動判定', '전체 녹화·자동 판정'] },
    { icon: 'package', text: ['快照:免重裝、免重登', 'Snapshots skip install and sign-in', '快照:免重装、免重登', 'スナップショットで再インストール・再ログイン不要', '스냅샷으로 재설치·재로그인 생략'] },
    { icon: 'coin', text: ['每一筆費用都看得到', 'Every charge itemised', '每一笔费用都看得到', '費用をすべて可視化', '모든 비용을 항목별로 확인'] },
  ] as ReadonlyArray<{ icon: InfoIconName; text: L5 }>,
  whyTitle: ['解決什麼問題', 'What it solves', '解决什么问题', '解決する課題', '해결하는 문제'] as L5,
  runtimesTitle: ['執行環境', 'Runtimes', '执行环境', '実行環境', '실행 환경'] as L5,
  runtimes: [
    { icon: 'cloud', name: ['Web', 'Web', 'Web', 'Web', 'Web'] },
    { icon: 'phone', name: ['Android 真機', 'Android device', 'Android 真机', 'Android 実機', 'Android 실기기'] },
    { icon: 'phone', name: ['iOS 真機', 'iOS device', 'iOS 真机', 'iOS 実機', 'iOS 실기기'] },
    { icon: 'package', name: ['Android 容器', 'Android container', 'Android 容器', 'Android コンテナ', 'Android 컨테이너'] },
    { icon: 'cpu', name: ['Windows PC', 'Windows PC', 'Windows PC', 'Windows PC', 'Windows PC'] },
  ] as ReadonlyArray<{ icon: InfoIconName; name: L5 }>,
  foot: [
    '部署在你自己的 AWS 帳號 · 資料依租戶隔離',
    'Runs in your own AWS account · data isolated per tenant',
    '部署在你自己的 AWS 账号 · 数据按租户隔离',
    'ご自身の AWS アカウントで稼働 · テナントごとにデータ分離',
    '자체 AWS 계정에서 실행 · 테넌트별 데이터 분리',
  ] as L5,
  formHint: [
    '使用管理員建立的帳號登入',
    'Sign in with the account your admin created',
    '使用管理员创建的账号登录',
    '管理者が作成したアカウントでログイン',
    '관리자가 만든 계정으로 로그인',
  ] as L5,
};

/** 第一次用邀請信臨時密碼登入時的「設定新密碼」表單文字。 */
const NEWPW = {
  title: ['設定新密碼', 'Set a new password', '设置新密码', '新しいパスワードを設定', '새 비밀번호 설정'] as L5,
  hint: [
    '這是第一次登入,請把邀請信裡的臨時密碼換成你自己的密碼(至少 8 碼,需含大寫、小寫與數字)。',
    'This is your first sign-in. Replace the temporary password from the invite email with your own (8+ characters with upper case, lower case and a digit).',
    '这是第一次登录,请把邀请邮件里的临时密码换成你自己的密码(至少 8 位,需含大写、小写与数字)。',
    '初回ログインです。招待メールの仮パスワードを自分のパスワードに変更してください(8 文字以上、大文字・小文字・数字を含む)。',
    '첫 로그인입니다. 초대 메일의 임시 비밀번호를 본인 비밀번호로 바꿔 주세요(8자 이상, 대문자·소문자·숫자 포함).',
  ] as L5,
  newPassword: ['新密碼', 'New password', '新密码', '新しいパスワード', '새 비밀번호'] as L5,
  confirm: ['再輸入一次', 'Confirm password', '再输入一次', 'もう一度入力', '비밀번호 확인'] as L5,
  submit: ['設定並登入', 'Set and sign in', '设置并登录', '設定してログイン', '설정 후 로그인'] as L5,
  mismatch: ['兩次輸入的密碼不一樣', 'The passwords do not match', '两次输入的密码不一样', 'パスワードが一致しません', '비밀번호가 일치하지 않습니다'] as L5,
  weak: [
    '密碼不符合規則:至少 8 碼,需含大寫、小寫與數字',
    'Password does not meet the rules: 8+ characters with upper case, lower case and a digit',
    '密码不符合规则:至少 8 位,需含大写、小写与数字',
    'パスワードが条件を満たしていません:8 文字以上、大文字・小文字・数字を含めてください',
    '비밀번호 규칙에 맞지 않습니다: 8자 이상, 대문자·소문자·숫자 포함',
  ] as L5,
  expired: [
    '這次登入已逾時,請重新用臨時密碼登入',
    'This sign-in session expired. Sign in again with the temporary password',
    '这次登录已超时,请重新用临时密码登录',
    'ログインの有効期限が切れました。仮パスワードでもう一度ログインしてください',
    '로그인 세션이 만료되었습니다. 임시 비밀번호로 다시 로그인해 주세요',
  ] as L5,
};

/** Cognito 預設密碼規則:8 碼以上,含大寫、小寫與數字。 */
export function meetsPasswordPolicy(pw: string): boolean {
  return pw.length >= 8 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw);
}

function Brand({ name }: { name: string }) {
  return (
    <span className="login__brand">
      <BrandMark className="login__logo" />
      <span className="login__brand-name">{name}</span>
    </span>
  );
}

export function LoginPage() {
  const { t, locale } = useI18n();
  const pick = (v: L5) => v[LOC_IDX[locale] ?? 1] ?? v[1];
  const { login, completeNewPassword } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 臨時密碼登入後 Cognito 要求換密碼:存下挑戰 session 與內部帳號。 */
  const [challenge, setChallenge] = useState<{ session: string; username: string } | null>(null);
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');
  const configured = isAuthConfigured();

  async function onSetNewPassword(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setError(null);
    if (newPw !== newPw2) {
      setError(pick(NEWPW.mismatch));
      return;
    }
    if (!meetsPasswordPolicy(newPw)) {
      setError(pick(NEWPW.weak));
      return;
    }
    setSubmitting(true);
    try {
      await completeNewPassword(challenge.username, newPw, challenge.session);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'InvalidPasswordException') {
        setError(pick(NEWPW.weak));
      } else if (name === 'NotAuthorizedException' || name === 'CodeMismatchException' || name === 'ExpiredCodeException') {
        setChallenge(null);
        setPassword('');
        setError(pick(NEWPW.expired));
      } else {
        setError(t('auth.errorGeneric'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NewPasswordRequiredError') {
        const c = err as Error & { session: string; username: string };
        setChallenge({ session: c.session, username: c.username });
        setNewPw('');
        setNewPw2('');
      } else if (name === 'NotAuthorizedException' || name === 'UserNotFoundException') {
        setError(t('auth.errorInvalid'));
      } else {
        setError(t('auth.errorGeneric'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login">
      <div className="login__bg" aria-hidden="true" />

      {/* 左側:這是什麼、為什麼需要它 */}
      <aside className="login__intro" aria-labelledby="login-intro-title">
        <div className="login__intro-inner">
          <Brand name={t('app.name')} />

          <div className="login__hero">
            <p className="login__eyebrow">{pick(INTRO.eyebrow)}</p>
            <h2 id="login-intro-title" className="login__headline">{pick(INTRO.headline)}</h2>
            <p className="login__lead">{pick(INTRO.lead)}</p>
          </div>

          {/* 主視覺:AI 看畫面 → 自己點 → 交出報告 */}
          <div className="login__art">
            <LoginIllustration />
          </div>

          {/* AI 的工作流程:五個圖示一條線 */}
          <ol className="login__pipe">
            {INTRO.pipeline.map((s) => (
              <li key={s.name[1]} className="login__pipe-step">
                <span className="login__pipe-dot" aria-hidden="true"><InfoIcon name={s.icon} size={15} /></span>
                <span>{pick(s.name)}</span>
              </li>
            ))}
          </ol>

          {/* 能做什麼:圖示 + 短句 */}
          <ul className="login__hl" aria-label={pick(INTRO.whyTitle)}>
            {INTRO.highlights.map((h) => (
              <li key={h.text[1]} className="login__hl-item">
                <span className="login__hl-icon" aria-hidden="true"><InfoIcon name={h.icon} size={18} /></span>
                <span>{pick(h.text)}</span>
              </li>
            ))}
          </ul>

          <section className="login__rt" aria-labelledby="login-rt-title">
            <h3 id="login-rt-title" className="login__section-title">{pick(INTRO.runtimesTitle)}</h3>
            <ul className="login__chips">
              {INTRO.runtimes.map((r) => (
                <li key={r.name[1]} className="login__chip">
                  <InfoIcon name={r.icon} size={14} />
                  <span>{pick(r.name)}</span>
                </li>
              ))}
            </ul>
          </section>

          <p className="login__foot">
            <InfoIcon name="cloud" size={14} />
            <span>{pick(INTRO.foot)}</span>
          </p>
        </div>
      </aside>

      {/* 右側:登入表單 */}
      <main className="login__panel" role="main">
        <div className="login__panel-top">
          <LanguageSelect className="login__lang" />
          <button
            type="button"
            className="login__theme"
            onClick={toggleTheme}
            aria-label={t('theme.toggle')}
            title={theme === 'dark' ? t('theme.light') : t('theme.dark')}
          >
            <ThemeGlyph theme={theme} />
          </button>
        </div>

        {challenge ? (
          <form className="login__card" onSubmit={onSetNewPassword} aria-labelledby="newpw-title">
            <div className="login__card-brand"><Brand name={t('app.name')} /></div>
            <div className="login__card-head">
              <h1 id="newpw-title" className="login__title">{pick(NEWPW.title)}</h1>
              <p className="login__sub" id="newpw-hint">{pick(NEWPW.hint)}</p>
            </div>

            <label className="login__field">
              <span className="login__label">{pick(NEWPW.newPassword)}</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                aria-describedby="newpw-hint"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                disabled={submitting}
              />
            </label>

            <label className="login__field">
              <span className="login__label">{pick(NEWPW.confirm)}</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={newPw2}
                onChange={(e) => setNewPw2(e.target.value)}
                disabled={submitting}
              />
            </label>

            {error && <p className="login__error" role="alert">{error}</p>}

            <button type="submit" className="login__submit" disabled={submitting}>
              {submitting ? t('auth.signingIn') : pick(NEWPW.submit)}
            </button>
          </form>
        ) : (
          <form className="login__card" onSubmit={onSubmit} aria-labelledby="login-title">
            {/* 小螢幕(左側隱藏時)也看得到品牌名 */}
            <div className="login__card-brand"><Brand name={t('app.name')} /></div>
            <div className="login__card-head">
              <h1 id="login-title" className="login__title">{t('auth.welcome')}</h1>
              <p className="login__sub">{pick(INTRO.formHint)}</p>
            </div>

            {!configured && <p className="login__notice" role="status">{t('auth.notConfigured')}</p>}

            <label className="login__field">
              <span className="login__label">{t('auth.email')}</span>
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting || !configured}
              />
            </label>

            <label className="login__field">
              <span className="login__label">{t('auth.password')}</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting || !configured}
              />
            </label>

            {error && <p className="login__error" role="alert">{error}</p>}

            <button type="submit" className="login__submit" disabled={submitting || !configured}>
              {submitting ? t('auth.signingIn') : t('auth.submit')}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
