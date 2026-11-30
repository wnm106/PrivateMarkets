// The capacity reader lives in @tapestrai/ui so surfaces read readings the same way.
// A relative path: the MCP server and the worker load this file without the web app's aliases.
export * from '../../../packages/ui/src/capacity/view';
