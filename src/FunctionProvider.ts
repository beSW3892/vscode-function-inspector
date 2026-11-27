// FunctionProvider.ts
import * as vscode from 'vscode';

import { DetailItem } from './DetailItem';
import { FileItem } from './FileItem';
import { ProviderRegistry } from './providers/ProviderRegistry';
import { DisplayOptions } from './DisplayOptions';
import { SymbolItem } from './SymbolItem';
import { FileStats } from './Stats';
export class FunctionProvider
implements vscode.TreeDataProvider<SymbolItem | DetailItem | FileItem>
{
    private registry: ProviderRegistry;

    private refreshEmitter =
        new vscode.EventEmitter<void>();

	private displayOptions: DisplayOptions =
	{
		showDetails: true,
		showParameters: true,
		showPaths: true,
		showSummary: true
	};

    constructor(
        registry: ProviderRegistry
    )
    {
        this.registry = registry;
    }

	private scanWorkspace = false;
	private statsCache = new Map<string, {
		version: number;
		stats: FileStats;
	}>();
	private statsRequests = new Map<string, {
		version: number;
		promise: Promise<FileStats>;
	}>();
	private symbolRequests = new Map<string, {
		version: number;
		promise: Promise<vscode.DocumentSymbol[] | undefined>;
	}>();
	private excludePatterns: string[] = [];
	private workspaceStats: FileStats = {
		functions: 0,
		lines: 0,
		functionLines: 0,
		symbolsProvided: true
	};
	private workspaceFileCount = 0;
	private selectedFiles: FileItem[] = [];
	private selectedStats?: FileStats;
	private selectionRequest = 0;
	private scanSignature?: string;
	private scanGeneration = 0;
	private scanProgress?: {
		processed: number;
		total: number;
		errors: number;
	};
	private lastScanErrors = 0;
	private warningScanStarted = false;
	private warningDismissed = false;
	private missingProviderFiles: string[] = [];

	private view?:vscode.TreeView<any>;

	readonly onDidChangeTreeData = this.refreshEmitter.event;

	private symbolCache = new Map<string, {
		version: number;
		symbols: vscode.DocumentSymbol[] | undefined;
	}>();

	private collectStats(
		symbols: vscode.DocumentSymbol[],
		lines: number,
		symbolsProvided: boolean
	): FileStats
	{
		let functions = 0;
		let functionLines = 0;

		const walk =
		(
			items: vscode.DocumentSymbol[]
		) =>
		{
			for(const symbol of items)
			{
				if(this.isFunction(symbol))
				{
					functions++;

					functionLines +=
						symbol.range.end.line -
						symbol.range.start.line +
						1;
				}

				walk(
					symbol.children ?? []
				);
			}
		};

		walk(symbols);

		return {
			functions,
			lines,
			functionLines,
			symbolsProvided
		};
	}

	private flattenSymbols(
		symbols: vscode.DocumentSymbol[]
	)
	{
		const results:
			vscode.DocumentSymbol[] = [];

		const walk =
		(
			items: vscode.DocumentSymbol[]
		) =>
		{
			for(const symbol of items)
			{
				results.push(symbol);

				walk(
					symbol.children ?? []
				);
			}
		};

		walk(symbols);

		return results;
	}

	private addStats(
		left: FileStats,
		right: FileStats
	): FileStats
	{
		return {
			functions: left.functions + right.functions,
			lines: left.lines + right.lines,
			functionLines: left.functionLines + right.functionLines,
			symbolsProvided:
				left.symbolsProvided && right.symbolsProvided
		};
	}

	get hasProviderWarning(): boolean
	{
		return (
			this.warningScanStarted &&
			!this.warningDismissed &&
			this.missingProviderFiles.length > 0
		);
	}

	getProviderWarningMessage(): string
	{
		const first = this.missingProviderFiles[0];
		return this.missingProviderFiles.length === 1
			? `This file does not have a language provider: ${first}.`
			: `This file and others do not have a language provider. Example: ${first}.`;
	}

	private async setProviderWarningFiles(files: string[]): Promise<void>
	{
		this.missingProviderFiles = [...new Set(files)].sort();

		await vscode.commands.executeCommand(
			'setContext',
			'functionInspector.hasProviderWarning',
			this.hasProviderWarning
		);
	}

	async clearProviderWarning(): Promise<void>
	{
		this.warningDismissed = true;
		await vscode.commands.executeCommand(
			'setContext',
			'functionInspector.hasProviderWarning',
			false
		);
	}

	private async updateWorkspaceStats(
		files: vscode.Uri[],
		generation: number
	): Promise<void>
	{
		this.workspaceStats = {
			functions: 0,
			lines: 0,
			functionLines: 0,
			symbolsProvided: true
		};
		this.workspaceFileCount = files.length;
		this.scanProgress = {
			processed: 0,
			total: files.length,
			errors: 0
		};
		this.lastScanErrors = 0;
		const missingProviderFiles: string[] = [];
		this.renderSummary();

		let processed = 0;
		let lastProgressBucket = 0;
		const concurrency = 8;

		for(let index = 0; index < files.length; index += concurrency)
		{
			if(generation !== this.scanGeneration)
			{
				return;
			}

			const batch = files.slice(index, index + concurrency);
			const results = await Promise.all(
				batch.map(
					async file =>
					{
						try
						{
							return {
								file,
								stats: await this.getStats(file)
							};
						}
						catch(error)
						{
							console.error(
								`Failed to scan ${file.toString()}`,
								error
							);
							return { file, stats: undefined };
						}
					}
				)
			);

			if(generation !== this.scanGeneration)
			{
				return;
			}

			for(const result of results)
			{
				const stats = result.stats;
				if(stats)
				{
					this.workspaceStats =
						this.addStats(this.workspaceStats, stats);

					if(!stats.symbolsProvided)
					{
						missingProviderFiles.push(
							vscode.workspace.asRelativePath(result.file)
						);
					}
				}
				else
				{
					this.scanProgress!.errors++;
				}
			}

			processed += batch.length;
			this.scanProgress!.processed = processed;

			const progressBucket =
				Math.floor(processed / files.length * 10);

			if(
				progressBucket > lastProgressBucket ||
				processed === files.length
			)
			{
				lastProgressBucket = progressBucket;
				await this.setProviderWarningFiles(missingProviderFiles);
				this.renderSummary();
			}
		}

		this.lastScanErrors = this.scanProgress?.errors ?? 0;
		this.scanProgress = undefined;
		this.renderSummary();
	}

	private startWorkspaceStats(files: vscode.Uri[]): void
	{
		const signature = files.map(file => file.toString()).join('\n');

		if(this.scanSignature === signature)
		{
			return;
		}

		this.scanSignature = signature;
		const generation = ++this.scanGeneration;
		void this.updateWorkspaceStats(files, generation);
	}

	private renderSummary(): void
	{
		if(!this.view)
		{
			return;
		}

		if(!this.scanWorkspace || !this.displayOptions.showSummary)
		{
			this.view.message = undefined;
			return;
		}

		const selected = this.selectedStats;
		const format = (value: number, total: number) =>
			selected !== undefined ? `${value} / ${total}` : `${total}`;
		const progress = this.scanProgress
			? `\nScanning ${Math.floor(this.scanProgress.processed / Math.max(this.scanProgress.total, 1) * 100)}% (${this.scanProgress.processed}/${this.scanProgress.total})`
			: '';
		const errors = this.scanProgress?.errors ?? this.lastScanErrors;
		const errorText = errors > 0 ? ` • ${errors} scan errors` : '';
		this.view.message =
			`• Files: ${format(this.selectedFiles.length, this.workspaceFileCount)} • ` +
			`Lines: ${format(selected?.lines ?? 0, this.workspaceStats.lines)}\n\n\n` +
			`• Functions: ${format(selected?.functions ?? 0, this.workspaceStats.functions)} • ` +
			`Function lines: ${format(selected?.functionLines ?? 0, this.workspaceStats.functionLines)}` +
			`${progress}${errorText}`;
	}

	async setSelectedFiles(files: FileItem[]): Promise<void>
	{
		this.selectedFiles = files;
		this.selectedStats = undefined;
		const request = ++this.selectionRequest;
		this.renderSummary();

		if(files.length === 0)
		{
			return;
		}

		let selectedStats: FileStats = {
			functions: 0,
			lines: 0,
			functionLines: 0,
			symbolsProvided: true
		};

		try
		{
			for(let index = 0; index < files.length; index += 8)
			{
				const batch = files.slice(index, index + 8);
				const results = await Promise.all(
					batch.map(file => this.getStats(file.uri))
				);

				for(const stats of results)
				{
					selectedStats = this.addStats(selectedStats, stats);
				}

				if(request !== this.selectionRequest)
				{
					return;
				}
			}
		}
		catch(error)
		{
			console.error('Failed to calculate selected file statistics', error);
			vscode.window.showErrorMessage(
				'Unable to calculate selected file statistics. See the extension logs.'
			);
			return;
		}

		this.selectedStats = selectedStats;
		this.renderSummary();
	}

	private makeSymbol(
		symbol: vscode.DocumentSymbol,
		uri: vscode.Uri
	)
	{
		return new SymbolItem(
			symbol,
			uri,
			this.displayOptions
		);
	}

	private isFunction(
		symbol: vscode.DocumentSymbol
	): boolean
	{
		return (
			symbol.kind === vscode.SymbolKind.Function ||
			symbol.kind === vscode.SymbolKind.Method ||
			symbol.kind === vscode.SymbolKind.Constructor
		);
	}

	private isContainer(
		symbol: vscode.DocumentSymbol
	): boolean
	{
		return (
			symbol.kind === vscode.SymbolKind.Class ||
			symbol.kind === vscode.SymbolKind.Struct ||
			symbol.kind === vscode.SymbolKind.Namespace
		);
	}

	private isDisplayableSymbol(
		symbol: vscode.DocumentSymbol
	): boolean
	{
		return (
			this.isFunction(symbol) ||
			this.isContainer(symbol)
		);
	}

    private async getSymbols(
        uri: vscode.Uri,
        document?: vscode.TextDocument
    )
    {
        const key = uri.toString();
        const doc = document ??
            await vscode.workspace.openTextDocument(uri);
        const version = doc.version;

        const cached = this.symbolCache.get(key);
        if(cached?.version === version)
        {
            return cached.symbols;
        }

        const pending = this.symbolRequests.get(key);
        if(pending?.version === version)
        {
            return pending.promise;
        }

        const promise = this.registry.getSymbols(doc).then(symbols =>
        {
            if(doc.version === version)
            {
                this.symbolCache.set(key, { version, symbols });
            }

            return symbols;
        });
        this.symbolRequests.set(key, { version, promise });
        void promise.then(
            () =>
            {
                if(this.symbolRequests.get(key)?.promise === promise)
                {
                    this.symbolRequests.delete(key);
                }
            },
            () =>
            {
                if(this.symbolRequests.get(key)?.promise === promise)
                {
                    this.symbolRequests.delete(key);
                }
            }
        );

        return promise;
    }

	private async getStats(
		uri:vscode.Uri
	)
	{
		const key = uri.toString();
		const document =
			await vscode.workspace.openTextDocument(uri);
		const version = document.version;

		const cached = this.statsCache.get(key);
		if(cached?.version === version)
		{
			return cached.stats;
		}

		const pending = this.statsRequests.get(key);
		if(pending?.version === version)
		{
			return pending.promise;
		}

		const promise = this.getSymbols(uri, document).then(symbols =>
		{
			const stats = this.collectStats(
				symbols ?? [],
				document.lineCount,
				symbols !== undefined
			);

			if(document.version === version)
			{
				this.statsCache.set(key, { version, stats });
			}

			return stats;
		});
		this.statsRequests.set(key, { version, promise });
		void promise.then(
			() =>
			{
				if(this.statsRequests.get(key)?.promise === promise)
				{
					this.statsRequests.delete(key);
				}
			},
			() =>
			{
				if(this.statsRequests.get(key)?.promise === promise)
				{
					this.statsRequests.delete(key);
				}
			}
		);

		return promise;
	}

	private getExcludePattern(): string | undefined
	{
		if(this.excludePatterns.length === 0)
		{
			return undefined;
		}

		const patterns = this.excludePatterns.flatMap(pattern =>
		{
			const normalized = pattern
				.replace(/\\/g, '/')
				.replace(/^\/+/, '');
			const isGlob = /[*?{}\[\]]/.test(normalized);
			const base = isGlob
				? normalized.startsWith('**/')
					? normalized
					: `**/${normalized}`
				: `**/${normalized.replace(/\/+$/, '')}`;

			return normalized.endsWith('/')
				? [`${base}/**`]
				: [base, `${base}/**`];
		});

		return `{${patterns.join(',')}}`;
	}

	getExcludePatterns(): string[]
	{
		return [...this.excludePatterns];
	}

	setExcludePatterns(patterns: string[]): void
	{
		this.excludePatterns = patterns;
		this.scanSignature = undefined;
		this.selectedFiles = [];
		this.selectedStats = undefined;
		this.selectionRequest++;
		this.refresh();
	}

	getDisplayOptions(): DisplayOptions
	{
		return { ...this.displayOptions };
	}

	setDisplayOptions(options: DisplayOptions): void
	{
		this.displayOptions = { ...options };
		this.renderSummary();
		this.refresh();
	}

	clearCache(
    uri:vscode.Uri
	)
	{
		const key =
			uri.toString();

		this.symbolCache.delete(key);
		this.statsCache.delete(key);
		if(this.selectedFiles.some(file => file.uri.toString() === key))
		{
			this.selectedStats = undefined;
		}
		this.scanSignature = undefined;
		this.scanGeneration++;
	}

	setView(
		view:
			vscode.TreeView<any>
	)
	{
		this.view = view;
	}

	async setFileMode(): Promise<void>
	{
		this.scanWorkspace = false;
		this.warningScanStarted = true;
		this.warningDismissed = false;
		await this.setProviderWarningFiles([]);
		const editor = vscode.window.activeTextEditor;
		if(editor)
		{
			this.clearCache(editor.document.uri);
		}
		this.scanProgress = undefined;
		this.lastScanErrors = 0;
		this.selectedFiles = [];
		this.selectedStats = undefined;
		this.view && (this.view.message = undefined);
		this.refresh();
	}

	async setFolderMode(): Promise<void>
	{
		this.scanWorkspace = true;
		this.warningScanStarted = true;
		this.warningDismissed = false;
		this.scanSignature = undefined;
		await this.setProviderWarningFiles([]);
		this.refresh();
	}

    refresh(clearCache = false)
	{
		if(clearCache)
		{
			this.symbolCache.clear();
			this.statsCache.clear();
			this.scanSignature = undefined;
			this.scanGeneration++;
			this.scanProgress = undefined;
			this.lastScanErrors = 0;
		}

		if(this.scanWorkspace && this.selectedFiles.length > 0)
		{
			void this.setSelectedFiles(this.selectedFiles);
		}

		this.refreshEmitter.fire();
	}

    toggleDetails(): boolean
	{
		this.displayOptions.showDetails =
			!this.displayOptions.showDetails;

		this.refresh();

		return this.displayOptions.showDetails;
	}
    
    toggleParameters(): boolean
	{
		this.displayOptions.showParameters =
			!this.displayOptions.showParameters;

		this.refresh();

		return this.displayOptions.showParameters;
	}

	togglePaths(): boolean
	{
		this.displayOptions.showPaths =
			!this.displayOptions.showPaths;

		this.refresh();

		return this.displayOptions.showPaths;
	}

	toggleSummary(): boolean
	{
		this.displayOptions.showSummary =
			!this.displayOptions.showSummary;

		this.renderSummary();
		this.refresh();

		return this.displayOptions.showSummary;
	}

	private sortSymbols(
		symbols: vscode.DocumentSymbol[]
	): vscode.DocumentSymbol[]
	{
		return [...symbols].sort(
			(a, b) =>
				a.range.start.line -
				b.range.start.line
		);
	}

    getTreeItem(
        item: SymbolItem | DetailItem | FileItem
	): vscode.TreeItem
	{
		return item;
	}

	async compare(
		a:SymbolItem,
		b:SymbolItem
	)
	{
		const docA =
			await vscode.workspace.openTextDocument(
				a.uri
			);

		const docB =
			await vscode.workspace.openTextDocument(
				b.uri
			);

		const textA =
			docA.getText(
				a.symbol.range
			);

		const textB =
			docB.getText(
				b.symbol.range
			);

		const left =
			await vscode.workspace.openTextDocument({
				content:textA
			});

		const right =
			await vscode.workspace.openTextDocument({
				content:textB
			});

		await vscode.commands.executeCommand(
			'vscode.diff',
			left.uri,
			right.uri,
			`${a.symbol.name} ↔ ${b.symbol.name}`,
			{
				preview:true
			}
		);
	}

	async getChildren(
		element?:
			| SymbolItem
			| DetailItem
			| FileItem
	)
	{
		// Detail rows never have children
		if(element instanceof DetailItem)
		{
			return [];
		}

		// File → top-level symbols
		if(element instanceof FileItem)
		{
			const symbols =
				await this.getSymbols(
					element.uri
				) ?? [];

			return this.sortSymbols(symbols)
				.filter(
					symbol =>
						this.isDisplayableSymbol(symbol)
				)
				.map(
					symbol =>
						this.makeSymbol(
							symbol,
							element.uri
						)
				);
		}

		// Symbol → child symbols + optional details
		if(element instanceof SymbolItem)
		{
			const children:
				(SymbolItem | DetailItem)[] =
				[];

			if(
				this.displayOptions.showDetails &&
				this.isFunction(element.symbol)
			)
			{
				const start =
					element.symbol.range.start.line + 1;

				const end =
					element.symbol.range.end.line + 1;

				children.push(
					new DetailItem(
						`Lines: ${end - start + 1}`
					)
				);

				children.push(
					new DetailItem(
						`Range: ${start}-${end}`
					)
				);
			}

			for(
				const child of element.symbol.children
			)
			{
				if(
					!this.isDisplayableSymbol(child)
				)
				{
					continue;
				}

				children.push(
					this.makeSymbol(
						child,
						element.uri
					)
				);
			}

			return children;
		}

		// ROOT
		if(this.scanWorkspace)
		{
			const files =
				await vscode.workspace.findFiles(
					'**/*',
					this.getExcludePattern()
				);

			files.sort(
				(a, b) =>
					vscode.workspace
						.asRelativePath(a)
						.localeCompare(
							vscode.workspace.asRelativePath(b)
						)
			);

			this.startWorkspaceStats(files);

			return files.map(
				file =>
					new FileItem(
						file,
						this.displayOptions.showPaths
					)
			);
		}

		const editor =
			vscode.window.activeTextEditor;

		if(!editor)
		{
			return [];
		}

		const symbols =
			await this.getSymbols(
				editor.document.uri
			);
		await this.setProviderWarningFiles(
			symbols === undefined
				? [vscode.workspace.asRelativePath(editor.document.uri)]
				: []
		);

		const displayableSymbols = this.sortSymbols(symbols ?? [])
			.filter(
				symbol =>
					this.isDisplayableSymbol(symbol)
			);

		if(displayableSymbols.length === 0)
		{
			return [
				new FileItem(
					editor.document.uri,
					this.displayOptions.showPaths
				)
			];
		}

		return displayableSymbols
			.map(
				symbol =>
					this.makeSymbol(
						symbol,
						editor.document.uri
					)
			);
	}
}