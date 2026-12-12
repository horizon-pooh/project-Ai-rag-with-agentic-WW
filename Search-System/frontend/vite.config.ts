import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base:"/console/",
  plugins:[react()],
  server:{
    host:"127.0.0.1",
    port:5173,
    strictPort:true,
    proxy:{"/admin/api/v1":"http://127.0.0.1:3000"},
  },
  preview:{host:"127.0.0.1"},
});
