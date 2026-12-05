import { Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { ConfigProvider } from "./config";
import { AuthGate } from "./components/AuthGate";
import { ChatPage } from "./pages/ChatPage";
import { ExpertPage } from "./pages/ExpertPage";
import { GalleryPage } from "./pages/GalleryPage";
import { IdeasPage } from "./pages/IdeasPage";
import { ThreadsPage } from "./pages/ThreadsPage";

// Keep shared authentication and server-config state above the route tree so
// every page gets the same access gate and model/vendor configuration.
export default function App() {
  return (
    <AuthGate>
      <ConfigProvider>
        <Routes>
          {/* AppShell owns navigation and settings; Outlet renders one active page inside it. */}
          <Route element={<AppShell />}>
            <Route path="/" element={<Navigate to="/chat" replace />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/threads" element={<ThreadsPage />} />
            <Route path="/expert" element={<ExpertPage />} />
            <Route path="/gallery" element={<GalleryPage />} />
            <Route path="/ideas" element={<IdeasPage />} />
          </Route>
        </Routes>
      </ConfigProvider>
    </AuthGate>
  );
}
