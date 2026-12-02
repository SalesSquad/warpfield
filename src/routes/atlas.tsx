import { createFileRoute } from "@tanstack/react-router";
import { AtlasExplorer } from "@/components/atlas/AtlasExplorer";
export const Route = createFileRoute("/atlas")({ component: AtlasExplorer });
