/// <reference types="vite/client" />
import type React from 'react';

export interface ElectronWebviewElement extends HTMLElement {
  src: string;
  partition?: string;
  reload(): void;
  goBack(): void;
  goForward(): void;
  getURL(): string;
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.HTMLAttributes<ElectronWebviewElement> & {
          src?: string;
          partition?: string;
          allowpopups?: string;
          webpreferences?: string;
        },
        ElectronWebviewElement
      >;
    }
  }
}
