import { Loader } from "../components/Loader";
import { Page, TabPanel } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import { moneyTabs, type MoneyTab } from "../layout/pages";
import { Bills } from "./Bills";
import { Budget } from "./Budget";
import { Exchange } from "./Exchange";
import { Stocks } from "./Stocks";
import type { MoneyState } from "./useMoney";
import "./money.css";

export default function MoneyPage({ money, tab, onSelect }: {
  money: MoneyState;
  tab: MoneyTab;
  onSelect: (tab: MoneyTab) => void;
}) {
  const { enabled } = usePages();
  const tabs = moneyTabs.filter(item => enabled(item.id));
  const selected = enabled(tab) ? tab : tabs[0].id;
  const { data, error, save, retry } = money;
  return (
    <Page title="Money" tabs={tabs} selected={selected} onSelect={onSelect}>
      <TabPanel id={selected} active key={selected}>
        {error ? <p role="alert">{error} <button className="action" onClick={retry}>Retry</button></p>
          : !data ? <Loader label="Loading Money…" /> : <div className="money">
            {selected === "money-budget" && <Budget data={data} save={save} />}
            {selected === "money-bills" && <Bills data={data} save={save} />}
            {selected === "money-exchange" && <Exchange home={data.currency} />}
            {selected === "money-stocks" && <Stocks symbols={data.symbols} onChange={symbols => save({ ...data, symbols })} />}
          </div>}
      </TabPanel>
    </Page>
  );
}
