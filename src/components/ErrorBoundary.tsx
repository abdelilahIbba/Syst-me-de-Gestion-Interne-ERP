/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Une erreur inattendue est survenue.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[DEVNAPP ErrorBoundary]', error, info.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen devnapp-canvas flex items-center justify-center p-6 font-sans">
          <div className="ios-card max-w-md w-full p-6 space-y-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#FCE8EC] border border-[#F3BCC8] text-[#9F1239] flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-base font-bold text-[#0D1B38]">
                Une erreur d’affichage est survenue
              </h1>
              <p className="text-xs text-[#546A8E] leading-relaxed">
                Vos données serveur restent intactes. Rechargez la page pour reprendre votre travail.
              </p>
              {this.state.message && (
                <div className="text-[11px] font-mono text-[#9F1239] bg-[#FCE8EC]/70 border border-[#F3BCC8] rounded-xl p-2 mt-2 break-words">
                  {this.state.message}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={this.handleReset}
              className="ios-btn-primary px-4 py-2.5 text-xs inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Recharger l’application</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
