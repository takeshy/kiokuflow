import { handleMcpRequest } from "~/services/mcp-server/server.server";

export const loader = ({ request }: { request: Request }) => handleMcpRequest(request);
export const action = ({ request }: { request: Request }) => handleMcpRequest(request);
