import { createFileRoute } from "@tanstack/react-router";
import { Warpfield } from "@/components/warp/Warpfield";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return <Warpfield />;
}
