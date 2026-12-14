import type { Meta, StoryObj } from "@storybook/react-vite";
import GfmMarkdownPreview from "~/components/ide/GfmMarkdownPreview";
import { I18nProvider } from "~/i18n/context";

const namespaces = `@prefix owl:    <http://www.w3.org/2002/07/owl#> .
@prefix rdf:    <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs:   <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd:    <http://www.w3.org/2001/XMLSchema#> .
@prefix dct:    <http://purl.org/dc/terms/> .
@prefix dcat:   <http://www.w3.org/ns/dcat#> .
@prefix prov:   <http://www.w3.org/ns/prov#> .
@prefix foaf:   <http://xmlns.com/foaf/0.1/> .
@prefix schema: <https://schema.org/> .
@prefix skos:   <http://www.w3.org/2004/02/skos/core#> .
@prefix ntwf:   <https://ontology.specialsolutions.example.com/workflow#> .`;

const workflow = `@prefix ntwf: <https://ontology.specialsolutions.example.com/workflow#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

ntwf:Review a ntwf:Task ;
    rdfs:label "レビュー"@ja ;
    ntwf:next ntwf:Approval .
ntwf:Approval a ntwf:Task ;
    rdfs:label "承認"@ja .`;

function turtle(source: string) {
  return ["```turtle", source, "```"].join("\n");
}

const article = `# ナレッジグラフとオントロジー

決定的な特徴は、データだけでなく意味もグラフに符号化することだ。そこにはクラスによるエンティティの型付け、意味を定義した関係、語彙やタクソノミーとして表した概念モデル、そしてグラフ内の言明を機械が解釈し推論に使えるようにする形式論理モデルが含まれる。

Hoganらがナレッジグラフを「現実世界の知識を蓄積し伝えることを目的とし、関心の対象となるエンティティをノード、それらの間の関係をエッジで表すデータのグラフ」と定義したときに引いたのが、この一線だ。[^20] EhrlingerとWößは、ナレッジグラフには背骨としてオントロジーが必須だと明言し、この違いをさらに鮮明にした。推論を可能にするこの形式モデルこそ、ナレッジグラフと、単にグラフ構造を使うデータベースとを隔てるものだ。[^21]

## ワークフローの例

レビューと承認はどちらもタスクです。図の \`ntwf:next\` は、レビューの次に承認が続くことを表します。

${turtle(workflow)}

## 接頭辞と名前空間

${turtle(namespaces)}

## 原注・参考文献

[^20]: Noy, N., Gao, Y., Jain, A., Narayanan, A., Patterson, A., & Taylor, J.（2019）「産業規模のナレッジグラフ：教訓と課題」Communications of the ACM, 62(8), 36–43。
[^21]: Ehrlinger, L., & Wöß, W.（2016）「ナレッジグラフの定義に向けて」SEMANTICS 2016、ポスター・デモ部門。`;

const meta = {
  title: "Templates/Markdown Preview",
  component: GfmMarkdownPreview,
  args: { content: article },
  argTypes: { content: { control: "text" } },
  render: (args) => (
    <I18nProvider language="ja">
      <main lang="ja" data-md-preview-root className="h-dvh overflow-y-auto bg-white dark:bg-gray-950">
        <article className="prose mx-auto max-w-3xl px-5 py-8 dark:prose-invert sm:px-8">
          <GfmMarkdownPreview {...args} />
        </article>
      </main>
    </I18nProvider>
  ),
} satisfies Meta<typeof GfmMarkdownPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const KnowledgeGraph: Story = { name: "ナレッジグラフと脚注" };
export const TurtleGraph: Story = { name: "Turtle の関係図", args: { content: turtle(workflow) } };
export const Namespaces: Story = { name: "名前空間の対応図", args: { content: turtle(namespaces) } };
