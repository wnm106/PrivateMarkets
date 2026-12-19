import { entityResolvers } from './entity';
import { entityAliasResolvers } from './entity-aliases';
import { dataQualityResolvers } from './dataquality';
import { lineageResolvers } from './lineage';
import { metadataResolvers } from './metadata';
import { intersectionResolvers } from './intersection';
import { sourceResolvers } from './source';
import { dataConnectionResolvers } from './dataconnection';
import { importMapResolvers } from './importmap';
import { precedenceResolvers } from './precedence';
import { goldenSourceResolvers } from './goldensource';
import { tenancyResolvers } from './tenancy';
import { complianceResolvers } from './compliance';
import { referenceListResolvers } from './referencelist';
import { reportingResolvers } from './reporting';
import { experienceResolvers } from './experience';
import { statementTemplateResolvers } from './statement-template';
import { templateInheritanceResolvers } from './template-inheritance';
import { surfaceResolvers } from './surface';
import { recordSurfaceResolvers } from './record-surfaces';
import { calculationResolvers } from './calculation';
import { reconciliationResolvers } from './reconciliation';
import { entityResolutionResolvers } from './entity-resolution';
import { dataFabricResolvers } from './data-fabric';
import { allocationResolvers } from './allocation';
import { fundSurfaceResolvers } from './fund-surface';
import { investorSurfaceResolvers } from './investor-surface';
import { fundRecResolvers } from './fund-rec';
import { cloResolvers } from './clo';
import { bdcResolvers } from './bdc';
import { fundHomeResolvers } from './fund-home';
import { securityBookResolvers } from './security-book';
import { operationsResolvers } from './operations';
import { crmResolvers } from './crm';
import { icMemoResolvers } from './ic-memo';
import { jobResolvers } from './jobs';
import { workflowResolvers } from './workflows';
import { feedResolvers } from './feeds';
import { documentResolvers } from './documents';
import { documentAnalysisResolvers } from './document-analysis';
import { assistantResolvers } from './assistant';
import { homeResolvers } from './home';
import { agentUsageResolvers } from './agent-usage';
import { responsibilityResolvers } from './responsibilities';
import { supportResolvers } from './support';
import { accountingResolvers } from './accounting';
import { onboardingResolvers } from './onboarding';
import { agentResolvers } from './agents';
import { dqReviewerResolvers } from './dq-reviewer';
import { cashRuleResolvers } from './cash-rules';
import { covenantResolvers } from './covenants';
import { excelResolvers } from './excel';
import { viewResolvers } from './views';
import { viewScopeResolvers } from './view-scopes';
import { certificationResolvers } from './certification';
import { clientCatalogResolvers } from './client-catalog';
import { reportTemplateResolvers } from './report-templates';
import { bundleResolvers } from './bundles';

export const resolvers = {
  Query: {
    ...entityResolvers.Query,
    ...entityAliasResolvers.Query,
    ...dataQualityResolvers.Query,
    ...lineageResolvers.Query,
    ...intersectionResolvers.Query,
    ...sourceResolvers.Query,
    ...precedenceResolvers.Query,
    ...goldenSourceResolvers.Query,
    ...dataConnectionResolvers.Query,
    ...importMapResolvers.Query,
    ...tenancyResolvers.Query,
    ...complianceResolvers.Query,
    ...referenceListResolvers.Query,
    ...reportingResolvers.Query,
    ...experienceResolvers.Query,
    ...calculationResolvers.Query,
    ...reconciliationResolvers.Query,
    // Only attributeRegister/domainTemplates are declared in the schema today.
    // The rest of metadataResolvers.Query (derivedAttributes, evaluateDerivedAttribute,
    // evaluateDerivedAttributesBatch) depends on the derived-attributes migration
    // (supabase/migrations/00011_derived_attributes.sql) which hasn't been applied yet,
    // and isn't exposed in typeDefs.ts, so it's intentionally left out here.
    attributeRegister: metadataResolvers.Query.attributeRegister,
    attributeSections: metadataResolvers.Query.attributeSections,
    domainTemplates: metadataResolvers.Query.domainTemplates,
    previewStatementTemplate: statementTemplateResolvers.Query.previewStatementTemplate,
    ...templateInheritanceResolvers.Query,
    ...surfaceResolvers.Query,
    ...recordSurfaceResolvers.Query,
    matchRules: entityResolutionResolvers.Query.matchRules,
    mergeCandidates: entityResolutionResolvers.Query.mergeCandidates,
    mergePreview: entityResolutionResolvers.Query.mergePreview,
    entityGraph: entityResolutionResolvers.Query.entityGraph,
    ...dataFabricResolvers.Query,
    previewAllocation: allocationResolvers.Query.previewAllocation,
    periodReturns: allocationResolvers.Query.periodReturns,
    performanceBook: allocationResolvers.Query.performanceBook,
    performanceIncome: allocationResolvers.Query.performanceIncome,
    icMemo: icMemoResolvers.Query.icMemo,
    fundSurface: fundSurfaceResolvers.Query.fundSurface,
    fundSummaries: fundSurfaceResolvers.Query.fundSummaries,
    ...investorSurfaceResolvers.Query,
    ...fundRecResolvers.Query,
    ...cloResolvers.Query,
    ...bdcResolvers.Query,
    ...fundHomeResolvers.Query,
    ...securityBookResolvers.Query,
    ...operationsResolvers.Query,
    ...crmResolvers.Query,
    ...jobResolvers.Query,
    ...workflowResolvers.Query,
    ...feedResolvers.Query,
    ...documentResolvers.Query,
    ...documentAnalysisResolvers.Query,
    ...assistantResolvers.Query,
    ...homeResolvers.Query,
    ...responsibilityResolvers.Query,
    ...supportResolvers.Query,
    ...accountingResolvers.Query,
    ...onboardingResolvers.Query,
    ...agentResolvers.Query,
    ...dqReviewerResolvers.Query,
    ...cashRuleResolvers.Query,
    ...covenantResolvers.Query,
    ...agentUsageResolvers.Query,
    ...excelResolvers.Query,
    ...viewResolvers.Query,
    ...viewScopeResolvers.Query,
    ...certificationResolvers.Query,
    ...clientCatalogResolvers.Query,
    ...reportTemplateResolvers.Query,
    ...bundleResolvers.Query,
  },
  
  Certification: certificationResolvers.Certification,
  BundleDraft: bundleResolvers.BundleDraft,
  PerformanceWindowResult: allocationResolvers.PerformanceWindowResult,
  Mutation: {
    ...entityResolvers.Mutation,
    ...crmResolvers.Mutation,
    ...fundRecResolvers.Mutation,
    ...operationsResolvers.Mutation,
    ...securityBookResolvers.Mutation,
    ...cloResolvers.Mutation,
    ...entityAliasResolvers.Mutation,
    ...dataQualityResolvers.Mutation,
    ...lineageResolvers.Mutation,
    ...intersectionResolvers.Mutation,
    ...sourceResolvers.Mutation,
    ...precedenceResolvers.Mutation,
    ...goldenSourceResolvers.Mutation,
    ...dataConnectionResolvers.Mutation,
    ...importMapResolvers.Mutation,
    ...tenancyResolvers.Mutation,
    ...complianceResolvers.Mutation,
    ...referenceListResolvers.Mutation,
    ...reportingResolvers.Mutation,
    ...experienceResolvers.Mutation,
    ...calculationResolvers.Mutation,
    ...reconciliationResolvers.Mutation,
    updateAttributeDefinition: metadataResolvers.Mutation.updateAttributeDefinition,
    createAttributeSection: metadataResolvers.Mutation.createAttributeSection,
    renameAttributeSection: metadataResolvers.Mutation.renameAttributeSection,
    reorderAttributeSections: metadataResolvers.Mutation.reorderAttributeSections,
    updateAttributeSection: metadataResolvers.Mutation.updateAttributeSection,
    deleteAttributeSection: metadataResolvers.Mutation.deleteAttributeSection,
    reorderSectionAttributes: metadataResolvers.Mutation.reorderSectionAttributes,
    deleteAttribute: metadataResolvers.Mutation.deleteAttribute,
    applyStatementTemplate: statementTemplateResolvers.Mutation.applyStatementTemplate,
    ...templateInheritanceResolvers.Mutation,
    mergeEntities: entityResolutionResolvers.Mutation.mergeEntities,
    updateMatchRule: entityResolutionResolvers.Mutation.updateMatchRule,
    createMatchRule: entityResolutionResolvers.Mutation.createMatchRule,
    commitAllocation: allocationResolvers.Mutation.commitAllocation,
    confirmDealAllocation: allocationResolvers.Mutation.confirmDealAllocation,
    refreshDealPerformance: allocationResolvers.Mutation.refreshDealPerformance,
    ...surfaceResolvers.Mutation,
    ...recordSurfaceResolvers.Mutation,
    ...jobResolvers.Mutation,
    ...workflowResolvers.Mutation,
    ...feedResolvers.Mutation,
    ...documentResolvers.Mutation,
    ...documentAnalysisResolvers.Mutation,
    ...assistantResolvers.Mutation,
    ...homeResolvers.Mutation,
    ...responsibilityResolvers.Mutation,
    ...supportResolvers.Mutation,
    ...accountingResolvers.Mutation,
    ...onboardingResolvers.Mutation,
    ...agentResolvers.Mutation,
    ...dqReviewerResolvers.Mutation,
    ...cashRuleResolvers.Mutation,
    ...investorSurfaceResolvers.Mutation,
    ...covenantResolvers.Mutation,
    ...excelResolvers.Mutation,
    ...viewResolvers.Mutation,
    ...viewScopeResolvers.Mutation,
    ...certificationResolvers.Mutation,
    ...clientCatalogResolvers.Mutation,
    ...reportTemplateResolvers.Mutation,
    ...bundleResolvers.Mutation,
  },
  
  Subscription: {},
  
  Entity: {
    ...entityResolvers.Entity,
    ...calculationResolvers.Entity,
    ...templateInheritanceResolvers.Entity,
  },
  Template: statementTemplateResolvers.Template,
  Workflow: workflowResolvers.Workflow,
  DataConnection: dataConnectionResolvers.DataConnection,
  NarrativeRun: reportingResolvers.NarrativeRun,
  ComplianceRule: complianceResolvers.ComplianceRule,
  ComplianceEvaluationRun: complianceResolvers.ComplianceEvaluationRun,
  AttributeDefinition: referenceListResolvers.AttributeDefinition,
  DomainTypeRecord: entityResolvers.DomainTypeRecord,
  DqPlanGroup: dqReviewerResolvers.DqPlanGroup,
};
