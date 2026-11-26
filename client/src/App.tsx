import { SignedIn, SignedOut, RedirectToSignIn } from "@clerk/clerk-react";
import AuthPage from "./pages/AuthPage";
import { VibeSync } from "./hooks/useWomenOnly";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { SyncUser } from "./components/SyncUser";
import Dashboard from "./pages/Dashboard";
import VehiclePooling from "./pages/VehiclePooling";
import DriverDashboard from "./pages/DriverDashboard";
import LiveTracking from "./pages/LiveTracking";
import Landing from "./pages/Landing";
import { SocketProvider } from "./context/SocketContext";
import { ThemeProvider } from "./context/ThemeContext";
import RouteDetails from "./pages/RouteDetails";
import AiRoutePlanner from "./pages/AiRoutePlanner";
import BookingPage from "./pages/BookingPage";
import AppAssistantChat from "./components/AppAssistantChat";
import GuestBanner from "./components/GuestBanner";
import SharedAutoPage from "./pages/SharedAutoPage";
import FeedbackWall from "./pages/FeedbackWall";

function App() {
  return (
    <ThemeProvider>
      <VibeSync />
      <SocketProvider>
        <BrowserRouter>
          <SignedIn>
            <GuestBanner />
          </SignedIn>
          <Routes>
            <Route
              path="/"
              element={
                <Landing />
              }
            />
            <Route path="/sign-in/*" element={<AuthPage mode="sign-in" />} />
            <Route
              path="/dashboard"
              element={
                <>
                  <SignedIn>
                    <Dashboard />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/pooling"
              element={
                <>
                  <SignedIn>
                    <VehiclePooling />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/route-details"
              element={
                <>
                  <SignedIn>
                    <RouteDetails />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/driver"
              element={
                <>
                  <SignedIn>
                    <DriverDashboard />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/tracking"
              element={
                <>
                  <SignedIn>
                    <LiveTracking />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/ai-route"
              element={
                <>
                  <SignedIn>
                    <AiRoutePlanner />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/shared-auto"
              element={
                <>
                  <SignedIn>
                    <SharedAutoPage />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/booking"
              element={
                <>
                  <SignedIn>
                    <BookingPage />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route
              path="/feedback-wall"
              element={
                <>
                  <SignedIn>
                    <FeedbackWall />
                  </SignedIn>
                  <SignedOut>
                    <RedirectToSignIn />
                  </SignedOut>
                </>
              }
            />
            <Route path="/sign-up/*" element={<AuthPage mode="sign-up" />} />
          </Routes>
          {/* SafarLink App Assistant — available on every signed-in page */}
          <SignedIn>
            <SyncUser />
            <AppAssistantChat />
          </SignedIn>
        </BrowserRouter>
      </SocketProvider>
    </ThemeProvider>
  );
}

export default App;
