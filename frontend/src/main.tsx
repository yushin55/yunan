import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./app/App";
import "./styles/global.css";
import "./styles/game-ui.css";
import "./styles/discussion.css";
import "./styles/news-footage.css";
import "./styles/flow.css";
import "./styles/home.css";
import "./styles/teacher-report.css";
import "./styles/navigation.css";
import "./styles/login.css";
import "./styles/teacher-room.css";
import "./styles/class-board.css";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
