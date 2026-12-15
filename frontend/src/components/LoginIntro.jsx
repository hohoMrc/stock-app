// M7：未登入時的功能介紹卡——先讓訪客看懂功能在做什麼，再決定要不要登入
export default function LoginIntro({ title, lead, points, onRequireLogin }) {
  return (
    <div className="page">
      <h2>{title}</h2>
      <div className="stock-card login-intro">
        <p className="login-intro-lead">{lead}</p>
        <ul className="login-intro-points">
          {points.map((p) => (
            <li key={p.label}><strong>{p.label}</strong>：{p.text}</li>
          ))}
        </ul>
        <p className="login-intro-note">登入後即可使用，資料只存在你的帳號下。</p>
        <button className="login-btn" onClick={onRequireLogin}>登入 / 註冊</button>
      </div>
    </div>
  );
}
