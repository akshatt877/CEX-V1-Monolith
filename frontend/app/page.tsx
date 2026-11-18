import { TerminalShell } from "../components/TerminalShell";
import { MarketFeedPanel } from "../src/features/market-feed";

export default function Home() {
  return (
    <>
      <TerminalShell />
      <MarketFeedPanel pair="BTCUSDT" />
    </>
  );
}
