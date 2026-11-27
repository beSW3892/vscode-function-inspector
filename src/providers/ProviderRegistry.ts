// ProviderRegistry.ts
import * as vscode from 'vscode';

import {
    FunctionAnalyzer
} from './FunctionAnalyzer';

export class ProviderRegistry
{
    private analyzers: FunctionAnalyzer[] = [];

    register(analyzer: FunctionAnalyzer)
    {
        this.analyzers.push(analyzer);
    }

    async getSymbols(
        document: vscode.TextDocument
    )
    {
        const analyzer =
            this.analyzers.find(
                a => a.canHandle(document)
            );

        if (!analyzer)
        {
            return undefined;
        }

        return analyzer.getSymbols(document);
    }
}