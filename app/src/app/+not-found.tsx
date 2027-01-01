import { Redirect } from 'expo-router';

/** An address the app doesn't have goes Home, in place of the router's own page with its Sitemap link. */
export default function NotFound() {
  return <Redirect href="/home" />;
}
