/**
 * The assistant's own tools, registered once for the chat route and the
 * confirm route, so a confirmed call runs the same tool the model asked for.
 * Server only.
 */
import { ToolRegistry } from '@tapestrai/mcp-server/src/lib/tool-registry';
import { registerDomainTools } from '@tapestrai/mcp-server/src/tools/domain-tools';
import { registerLineageTools } from '@tapestrai/mcp-server/src/tools/lineage-tools';
import { registerDocumentTools } from '@tapestrai/mcp-server/src/tools/document-tools';
import { registerOverrideTools } from '@tapestrai/mcp-server/src/tools/override-tools';
import { registerDQTools } from '@tapestrai/mcp-server/src/tools/dq-tools';
import { registerDQRuleTools } from '@tapestrai/mcp-server/src/tools/dq-rule-tools';
import { registerDqReviewerTools } from '@tapestrai/mcp-server/src/tools/dq-reviewer-tools';
import { registerDqProfileTools } from '@tapestrai/mcp-server/src/tools/dq-profile-tools';
import { registerCashRuleTools } from '@tapestrai/mcp-server/src/tools/cash-rule-tools';
import { registerKycTools } from '@tapestrai/mcp-server/src/tools/kyc-tools';
import { registerWorkflowTools } from '@tapestrai/mcp-server/src/tools/workflow-tools';
import { registerImportMapTools } from '@tapestrai/mcp-server/src/tools/import-map-tools';
import { registerPositionFileTools } from '@tapestrai/mcp-server/src/tools/position-file-tools';
import { registerSpecialistTools } from '@tapestrai/mcp-server/src/tools/specialist-tools';
import { registerComplianceTools } from '@tapestrai/mcp-server/src/tools/compliance-tools';
import { registerAccountingTools } from '@tapestrai/mcp-server/src/tools/accounting-tools';
import { registerReportingTools } from '@tapestrai/mcp-server/src/tools/reporting-tools';
import { registerQueryTools } from '@tapestrai/mcp-server/src/tools/query-data';
import { registerNarrativeTools } from '@tapestrai/mcp-server/src/tools/narrative-tools';
import { registerExternalIdTools } from '@tapestrai/mcp-server/src/tools/external-id-tools';
import { registerCovenantTools } from '@tapestrai/mcp-server/src/tools/covenant-tools';
import { registerSurfaceTools } from '@tapestrai/mcp-server/src/tools/surface-tools';
import { registerViewTools } from '@tapestrai/mcp-server/src/tools/view-tools';
import { registerPopulationTools } from '@tapestrai/mcp-server/src/tools/population-tools';
import { registerGuideTools } from '@tapestrai/mcp-server/src/tools/guide-tools';
import { registerSupportTools } from '@tapestrai/mcp-server/src/tools/support-tools';
import { registerHomeWidgetTools } from '@tapestrai/mcp-server/src/tools/home-widget-tools';
import { registerWebSearchTool } from '@/lib/web-search-tool';
// Registers the guides that live with their features (surface manifests) before any tool reads them.
import './app-guides';

export const toolRegistry = new ToolRegistry();
registerDomainTools(toolRegistry);
registerLineageTools(toolRegistry);
registerDocumentTools(toolRegistry);
registerOverrideTools(toolRegistry);
registerDQTools(toolRegistry);
registerDQRuleTools(toolRegistry);
registerDqReviewerTools(toolRegistry);
registerDqProfileTools(toolRegistry);
registerCashRuleTools(toolRegistry);
registerKycTools(toolRegistry);
registerWorkflowTools(toolRegistry);
registerImportMapTools(toolRegistry);
registerPositionFileTools(toolRegistry);
registerSpecialistTools(toolRegistry);
registerComplianceTools(toolRegistry);
registerAccountingTools(toolRegistry);
registerReportingTools(toolRegistry);
registerQueryTools(toolRegistry);
registerNarrativeTools(toolRegistry);
registerExternalIdTools(toolRegistry);
registerCovenantTools(toolRegistry);
registerSurfaceTools(toolRegistry);
registerViewTools(toolRegistry);
registerPopulationTools(toolRegistry);
registerGuideTools(toolRegistry);
registerSupportTools(toolRegistry);
registerHomeWidgetTools(toolRegistry);
registerWebSearchTool(toolRegistry);
