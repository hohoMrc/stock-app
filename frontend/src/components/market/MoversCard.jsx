import { useState } from "react";
import { Card, ChangeText, PillGroup } from "../ui";

// A7：漲幅王／跌幅王保留在側欄，合併成一卡兩個分頁籤；點個股跳個股頁。
export default function MoversCard({ up, down, onSelect, stamp, loadState, onRetry }) {
  const [tab, setTab] = useState("up");
  const list = (tab === "up" ? up : down) || [];
  return (
    <Card title="漲跌幅排行" stamp={stamp} onRetry={onRetry} emptyText="暫無資料"
      state={loadState === "loading" ? "loading" : loadState === "error" ? "error" : "ok"}>
      <PillGroup className="mo-mover-tabs" label="漲跌幅" value={tab} onChange={setTab}
        options={[{ value: "up", label: "漲幅王 Top5" }, { value: "down", label: "跌幅王 Top5" }]} />
      {!list.length ? <p className="ui-empty">暫無資料</p> : list.map((s) => (
        <button type="button" key={s.ticker} className="mo-hl-row mo-mover-row" onClick={() => onSelect(s.ticker)}>
          <span className="mo-hl-name"><b className="num">{s.ticker}</b> {s.name}</span>
          <span className="num">{s.close ?? ""}</span>
          <ChangeText pct={s.change_pct} />
        </button>
      ))}
    </Card>
  );
}
