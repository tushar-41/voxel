import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, useRouteError } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { AuthProvider, RequireAuth } from './auth';
import { AuthPage } from './pages/AuthPage';
import { JoinPage } from './pages/JoinPage';
import { RoomsPage } from './pages/RoomsPage';
import { Loading, Problem } from './ui';
import '@fontsource-variable/onest';
import './styles.css';

function RouteError() {
  const notFound = (useRouteError() as { status?: number } | undefined)?.status === 404;
  return notFound ? (
    <Problem title="Page not found" detail="There is nothing at this address." />
  ) : (
    <Problem
      title="This page did not load"
      detail="Reload to try again. If you were offline, reconnect first."
      onRetry={() => location.reload()}
      retryLabel="Reload"
    />
  );
}

// The call and player pages are separate downloads because livekit-client and hls.js are large.
const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    hydrateFallbackElement: <Loading />,
    children: [
      { path: '/login', element: <AuthPage key="login" mode="login" /> },
      { path: '/signup', element: <AuthPage key="signup" mode="signup" /> },
      {
        element: <RequireAuth />,
        children: [
          { path: '/', element: <RoomsPage /> },
          { path: '/join/:code', element: <JoinPage /> },
          { path: '/rooms/:id', lazy: () => import('./pages/RoomPage') },
          { path: '/rooms/:id/watch', lazy: () => import('./pages/WatchPage') },
          { path: '/rooms/:id/recordings', lazy: () => import('./pages/RecordingsPage') },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </StrictMode>,
);
