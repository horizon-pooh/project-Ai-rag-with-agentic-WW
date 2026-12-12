import {StrictMode} from "react";
import {createRoot} from "react-dom/client";
import {BrowserRouter} from "react-router-dom";
import {App} from "./app/app.tsx";
import {CONSOLE_BASE} from "./app/navigation.ts";
import "./shared/styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode><BrowserRouter basename={CONSOLE_BASE}><App/></BrowserRouter></StrictMode>,
);
