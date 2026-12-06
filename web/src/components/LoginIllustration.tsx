/**
 * 登入頁主視覺:一張圖講完「AI 看畫面 → 自己點 → 交出報告」。
 *
 * 左邊是一台裝置,畫面上是遊戲(掃描線在動 = AI 正在看);準星落在 PLAY 按鈕上,
 * 游標點下去有一圈漣漪;右邊是報告卡,三行打勾加一個 PASS。
 * 顏色全部走 CSS 變數(LoginPage.css 的 --lg-*),亮暗主題各自一套,不寫死。
 * 純裝飾:aria-hidden,旁邊的標題與文字才是給報讀器的內容。
 */
export function LoginIllustration() {
  return (
    <svg className="lgill" viewBox="0 0 440 250" role="presentation" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="lgill-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--lg-cyan)" />
          <stop offset="55%" stopColor="var(--lg-indigo)" />
          <stop offset="100%" stopColor="var(--lg-purple)" />
        </linearGradient>
        <linearGradient id="lgill-screen" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--lg-screen-top)" />
          <stop offset="100%" stopColor="var(--lg-screen-bot)" />
        </linearGradient>
        <clipPath id="lgill-clip">
          <rect x="26" y="28" width="196" height="194" rx="12" />
        </clipPath>
      </defs>

      {/* 裝置外框 */}
      <rect x="14" y="16" width="220" height="218" rx="20" className="lgill__device" />
      <rect x="26" y="28" width="196" height="194" rx="12" fill="url(#lgill-screen)" />

      <g clipPath="url(#lgill-clip)">
        {/* 遊戲畫面:轉輪三格 + 金幣 */}
        <g className="lgill__reels">
          <rect x="44" y="56" width="48" height="62" rx="8" />
          <rect x="100" y="56" width="48" height="62" rx="8" />
          <rect x="156" y="56" width="48" height="62" rx="8" />
        </g>
        <g className="lgill__sym">
          <circle cx="68" cy="87" r="12" />
          <path d="M124 75l10 12-10 12-10-12z" />
          <circle cx="180" cy="87" r="12" />
        </g>
        <circle cx="52" cy="140" r="7" className="lgill__coin" />
        <circle cx="66" cy="146" r="7" className="lgill__coin" />
        {/* PLAY 按鈕 */}
        <rect x="74" y="164" width="100" height="36" rx="18" fill="url(#lgill-grad)" />
        <text x="124" y="187" textAnchor="middle" className="lgill__btn-text">PLAY</text>
        {/* 掃描線:AI 正在看畫面 */}
        <rect x="26" y="28" width="196" height="26" className="lgill__scan" />
      </g>

      {/* 準星 + 點擊漣漪 + 游標 */}
      <g className="lgill__target">
        <circle cx="124" cy="182" r="24" />
        <path d="M124 152v10M124 202v10M94 182h10M144 182h10" />
      </g>
      <circle cx="132" cy="190" r="6" className="lgill__ripple" />
      <path d="M132 190l0 22 6-6 5 10 5-2-5-10 8 0z" className="lgill__cursor" />

      {/* AI 節點:眼睛 */}
      <g className="lgill__ai">
        <circle cx="300" cy="46" r="24" />
        <path d="M286 46c4-7 9-10 14-10s10 3 14 10c-4 7-9 10-14 10s-10-3-14-10z" className="lgill__eye" />
        <circle cx="300" cy="46" r="4" className="lgill__pupil" />
      </g>
      <path d="M276 52 C 246 66, 236 92, 214 104" className="lgill__link" />
      <path d="M300 70 L 300 102" className="lgill__link" />

      {/* 報告卡 */}
      <g className="lgill__report">
        <rect x="246" y="104" width="180" height="128" rx="14" className="lgill__card" />
        <rect x="262" y="120" width="70" height="8" rx="4" className="lgill__line lgill__line--title" />
        <rect x="350" y="114" width="60" height="22" rx="11" className="lgill__pass" />
        <text x="380" y="129" textAnchor="middle" className="lgill__pass-text">PASS</text>
        {[150, 176, 202].map((y, i) => (
          <g key={y} className="lgill__row" style={{ animationDelay: `${0.6 + i * 0.35}s` }}>
            <circle cx="270" cy={y} r="8" className="lgill__check-bg" />
            <path d={`M266 ${y}l3 3 5-6`} className="lgill__check" />
            <rect x="286" y={y - 4} width={[110, 90, 120][i]} height="8" rx="4" className="lgill__line" />
          </g>
        ))}
      </g>
    </svg>
  );
}
