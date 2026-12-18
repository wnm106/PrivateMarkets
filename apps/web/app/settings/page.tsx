import { redirect } from 'next/navigation';

/** Settings has one page so far: Widgets. */
export default function SettingsPage() {
  redirect('/settings/widgets');
}
