import { redirect } from 'next/navigation';

// The breadcrumb links "Runs" here from a run page. Runs are listed on the workflows page's Runs tab.
export default function WorkflowRunsIndexPage() {
  redirect('/workflows?tab=runs');
}
