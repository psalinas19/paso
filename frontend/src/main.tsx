import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { followOtherTabs } from "./account/space";
import { App } from "./App";
import "./index.css";

followOtherTabs();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
